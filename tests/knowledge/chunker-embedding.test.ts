import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { AdaptiveChunkingStrategy } from "../../src/knowledge/chunker/adaptive-chunker.js";
import {
  LoopbackEmbeddingStrategy,
  assertLoopbackEmbeddingUrl,
} from "../../src/knowledge/embedding/loopback-embedding-strategy.js";
import { NoopBm25EmbeddingStrategy } from "../../src/knowledge/embedding/noop-bm25-embedding-strategy.js";
import {
  ChunkTypeSchema,
  validateChunkTypesForDomain,
} from "../../src/knowledge/types.js";
import { validateApiSpecIR } from "../../src/ir/api-spec-ir.js";

const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.close(() => resolve());
        }),
    ),
  );
});

describe("AdaptiveChunkingStrategy & EmbeddingStrategy", () => {
  it("handles endpoint/model, heading, function, recursive, parent-child, diagnostics & preview cap", () => {
    const chunker = new AdaptiveChunkingStrategy();

    // 1. OpenAPI endpoint + model + retrieval hints
    const apiSpec = validateApiSpecIR({
      openapi: "3.0.3",
      info: { title: "Orders API", version: "1.0.0" },
      paths: {
        "/v1/orders": {
          post: {
            operationId: "createOrder",
            summary: "Create order",
            responses: { "201": { description: "Created" } },
          },
        },
      },
      components: {
        schemas: {
          Order: {
            type: "object",
            properties: { id: { type: "string" } },
          },
        },
      },
    });
    const apiOut = chunker.splitWithDiagnostics(apiSpec, "openapi.json", {
      domain: "api",
      withRetrievalHints: true,
    });
    expect(apiOut.chunks.map((c) => c.chunkType)).toEqual(["endpoint", "model"]);
    expect(apiOut.chunks[0]!.hints?.relatedEndpoints).toContain("POST /v1/orders");
    expect(apiOut.chunks[0]!.hints?.weight).toBeGreaterThanOrEqual(0);
    expect(apiOut.chunks[0]!.hints?.weight).toBeLessThanOrEqual(1);

    // 2. Markdown heading strategy
    const mdOut = chunker.splitWithDiagnostics(
      "# Intro\n\nHello world.\n\n## Details\n\nMore details here.",
      "guide.md",
      { domain: "design" },
    );
    expect(mdOut.diagnostics.selectedTier).toBe("heading");
    expect(mdOut.chunks.every((c) => c.chunkType === "heading")).toBe(true);

    // 3. Unstructured plain prose rejects heading & function -> falls back to recursive with TierRejection
    const plainOut = chunker.splitWithDiagnostics(
      "Plain paragraph text without markdown headings or exported code symbols.",
      "notes.txt",
      { domain: "design" },
    );
    expect(plainOut.diagnostics.selectedTier).toBe("recursive");
    expect(plainOut.diagnostics.rejected.map((r) => r.tier)).toEqual([
      "heading",
      "function",
    ]);

    // 4. Parent-child block chunking + preview cap enforcement
    const longProse = Array.from({ length: 80 }, (_, i) => `Sentence number ${i} about API gateways.`).join(" ");
    const pcOut = chunker.splitWithDiagnostics(longProse, "long.md", {
      parentChild: true,
      parentMaxTokens: 200,
      childMaxTokens: 40,
      previewCapChars: 300,
      previewCapChunks: 4,
    });
    expect(pcOut.diagnostics.selectedTier).toBe("parent_child");
    expect(pcOut.diagnostics.truncated).toBe(true);
    expect(pcOut.chunks.length).toBeLessThanOrEqual(4);
    expect(pcOut.chunks[0]!.parentChunkId).toBeDefined();
  });

  it("enforces canonical 10-value chunkType enum and domain isolation", () => {
    expect(ChunkTypeSchema.options).toEqual([
      "endpoint",
      "model",
      "heading",
      "func",
      "doc",
      "code",
      "patent",
      "news",
      "regulation",
      "social",
    ]);
    expect(validateChunkTypesForDomain("intel", ["patent", "regulation"])).toEqual([
      "patent",
      "regulation",
    ]);
    expect(() => validateChunkTypesForDomain("api", ["patent"])).toThrowError(
      /incompatible with domain/,
    );
  });

  it("permits loopback embeddings, blocks public hosts with PERMISSION_DENIED, and degrades cleanly to bm25", async () => {
    expect(() => assertLoopbackEmbeddingUrl("https://api.openai.com/v1")).toThrowError(
      /Refusing non-loopback/,
    );

    const server = http.createServer((req, res) => {
      if (req.url === "/v1/embeddings" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body) as { input: string[] };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              data: parsed.input.map((_t, index) => ({
                index,
                embedding: [0.1, 0.2, 0.3],
              })),
            }),
          );
        });
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const addr = server.address() as { port: number };

    const loopback = new LoopbackEmbeddingStrategy({
      baseUrl: `http://127.0.0.1:${addr.port}/v1`,
      modelId: "bge-m3-local",
    });
    const okRes = await loopback.embedBatch({ texts: ["hello", "world"] });
    expect(okRes.degraded).toBeNull();
    expect(okRes.modelId).toBe("bge-m3-local");
    expect(okRes.dimensions).toBe(3);
    expect(okRes.embeddings).toHaveLength(2);

    const noop = new NoopBm25EmbeddingStrategy("missing-model");
    const degRes = await noop.embedBatch({ texts: ["hello"] });
    expect(degRes.embeddings).toBeNull();
    expect(degRes.degraded).toBe("bm25");
  });
});
