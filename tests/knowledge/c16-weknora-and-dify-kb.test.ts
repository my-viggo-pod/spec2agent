import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ParserEngineRegistry } from "../../src/ingestion/doc-parser/registry.js";
import type { ParserStrategy } from "../../src/ingestion/doc-parser/types.js";
import { startDifyExternalKbServer } from "../../src/knowledge/dify-external-kb-server.js";
import {
  resolveRagEngineDriver,
  WEKNORA_LITE_RECOMMENDED_VERSION,
} from "../../src/knowledge/driver/driver-factory.js";
import { LocalSqliteFtsDriver } from "../../src/knowledge/driver/local-sqlite-fts-driver.js";
import { AdaptiveChunkingStrategy } from "../../src/knowledge/chunker/adaptive-chunker.js";
import { NoopBm25EmbeddingStrategy } from "../../src/knowledge/embedding/noop-bm25-embedding-strategy.js";
import { runCapture } from "../helpers-cli.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

describe("C16 WeKnora-lite v0.9.1 Delegation, PDF Specialist Guardrail & Dify External KB", () => {
  it("resolves weknora-lite when URL is configured and falls back cleanly when preferred binary is absent", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-c16-drv-"));
    tempDirs.push(tmp);

    const prevPrefer = process.env.APIFORGE_PREFER_WEKNORA_LITE;
    const prevBin = process.env.APIFORGE_WEKNORA_LITE_BIN;
    const prevUrl = process.env.APIFORGE_WEKNORA_LITE_URL;
    try {
      delete process.env.APIFORGE_WEKNORA_LITE_URL;
      process.env.APIFORGE_WEKNORA_LITE_BIN = path.join(tmp, "nonexistent-weknora-lite");
      process.env.APIFORGE_PREFER_WEKNORA_LITE = "1";

      const fallback = resolveRagEngineDriver({ driver: "auto", workdir: tmp });
      expect(fallback.kind).toBe("local-sqlite");
      expect(fallback.fallbackReason).toContain("weknora-lite");

      const explicit = resolveRagEngineDriver({
        driver: "auto",
        workdir: tmp,
        weknoraUrl: "http://127.0.0.1:18910",
      });
      expect(explicit.kind).toBe("weknora-lite");
      expect(explicit.upstreamVersion).toBe(WEKNORA_LITE_RECOMMENDED_VERSION);
    } finally {
      if (prevPrefer === undefined) delete process.env.APIFORGE_PREFER_WEKNORA_LITE;
      else process.env.APIFORGE_PREFER_WEKNORA_LITE = prevPrefer;
      if (prevBin === undefined) delete process.env.APIFORGE_WEKNORA_LITE_BIN;
      else process.env.APIFORGE_WEKNORA_LITE_BIN = prevBin;
      if (prevUrl === undefined) delete process.env.APIFORGE_WEKNORA_LITE_URL;
      else process.env.APIFORGE_WEKNORA_LITE_URL = prevUrl;
    }
  });

  it("enforces specialist PDF routing guardrail (never routes PDF to markitdown)", () => {
    const registry = new ParserEngineRegistry();
    const fakeMarkitdown: ParserStrategy = {
      id: "markitdown",
      supportedFormats: ["html", "pdf"],
      canHandle: () => true,
      parse: async () => {
        throw new Error("should not be called for pdf");
      },
    };
    const fakePdfInspector: ParserStrategy = {
      id: "pdf-inspector",
      supportedFormats: ["pdf"],
      canHandle: (_p, fmt) => fmt === "pdf",
      parse: async () => {
        throw new Error("stub");
      },
    };
    registry.register(fakeMarkitdown);
    registry.register(fakePdfInspector, { role: "type-default" });

    // Default PDF resolution picks pdf-inspector, never markitdown
    expect(registry.resolve("/tmp/spec.pdf", "pdf").id).toBe("pdf-inspector");
    // Explicit override to markitdown for PDF is rejected
    expect(() => registry.resolve("/tmp/spec.pdf", "pdf", "markitdown")).toThrow(
      /pdf-inspector/i,
    );
  });

  it("serves Dify External Knowledge Base POST /retrieval with Bearer auth and single-domain isolation", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-c16-dify-"));
    tempDirs.push(tmp);
    const dbPath = path.join(tmp, "kb.sqlite");
    const driver = new LocalSqliteFtsDriver(dbPath, tmp);
    const chunker = new AdaptiveChunkingStrategy();
    const embedding = new NoopBm25EmbeddingStrategy();

    try {
      await driver.ingest(
        {
          docId: "doc-orders-1",
          domain: "orders",
          sourcePath: "orders.md",
          contentHash: "sha256:orders1",
          content: "# Orders API\n\nPOST /v1/orders creates a new checkout order with idempotency key.",
        },
        chunker,
        embedding,
      );
      await driver.ingest(
        {
          docId: "doc-payments-1",
          domain: "payments",
          sourcePath: "payments.md",
          contentHash: "sha256:payments1",
          content: "# Payments API\n\nPOST /v1/refunds refunds a settled payment transaction.",
        },
        chunker,
        embedding,
      );

      const server = await startDifyExternalKbServer({
        driver,
        embedding,
        authToken: "secret-dify-token",
        port: 0,
      });

      try {
        // 1. Health endpoint
        const health = await fetch(`${server.url}/health`);
        expect(health.status).toBe(200);
        const healthJson = (await health.json()) as { status: string };
        expect(healthJson.status).toBe("ok");

        // 2. Unauthorized rejected with 401
        const unauth = await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ knowledge_id: "orders", query: "checkout" }),
        });
        expect(unauth.status).toBe(401);
        const unauthJson = (await unauth.json()) as { error_code: number };
        expect(unauthJson.error_code).toBe(1002);

        // 3. Authorized domain-isolated query
        const ok = await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer secret-dify-token",
          },
          body: JSON.stringify({
            knowledge_id: "orders",
            query: "checkout order",
            retrieval_setting: { top_k: 5, score_threshold: 0 },
          }),
        });
        expect(ok.status).toBe(200);
        const okJson = (await ok.json()) as {
          records: Array<{ content: string; score: number; title: string; metadata: { domain: string } }>;
        };
        expect(okJson.records.length).toBeGreaterThan(0);
        expect(okJson.records.every((r) => r.metadata.domain === "orders")).toBe(true);
        expect(okJson.records[0]!.content.toLowerCase()).toContain("order");

        // 4. High score_threshold filters out low-score hits cleanly
        const filtered = await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer secret-dify-token",
          },
          body: JSON.stringify({
            knowledge_id: "orders",
            query: "checkout order",
            retrieval_setting: { top_k: 5, score_threshold: 999 },
          }),
        });
        expect(filtered.status).toBe(200);
        const filteredJson = (await filtered.json()) as { records: unknown[] };
        expect(filteredJson.records).toEqual([]);
      } finally {
        await server.close();
      }
    } finally {
      await driver.close();
    }
  });

  it("fails closed with exit code 8 (AUTH_REQUIRED) when kb serve-dify has no auth token", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-c16-cli-"));
    tempDirs.push(tmp);
    const r = await runCapture(["kb", "serve-dify", "--workdir", tmp, "--json"]);
    expect(r.code).toBe(8);
    expect(r.json.error.code).toBe("AUTH_REQUIRED");
  });
});
