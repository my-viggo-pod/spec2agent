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
import type { RagEngineDriver } from "../../src/knowledge/types.js";
import { runCapture } from "../helpers-cli.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

describe("C16 WeKnora-lite v0.9.1 Delegation, PDF Specialist Guardrail & Dify External KB", () => {
  it("resolves weknora-lite when URL is configured and falls back cleanly when preferred binary is absent", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-c16-drv-"));
    tempDirs.push(tmp);

    const prevPrefer = process.env.SPEC2AGENT_PREFER_WEKNORA_LITE;
    const prevBin = process.env.SPEC2AGENT_WEKNORA_LITE_BIN;
    const prevUrl = process.env.SPEC2AGENT_WEKNORA_LITE_URL;
    try {
      delete process.env.SPEC2AGENT_WEKNORA_LITE_URL;
      process.env.SPEC2AGENT_WEKNORA_LITE_BIN = path.join(tmp, "nonexistent-weknora-lite");
      process.env.SPEC2AGENT_PREFER_WEKNORA_LITE = "1";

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
      if (prevPrefer === undefined) delete process.env.SPEC2AGENT_PREFER_WEKNORA_LITE;
      else process.env.SPEC2AGENT_PREFER_WEKNORA_LITE = prevPrefer;
      if (prevBin === undefined) delete process.env.SPEC2AGENT_WEKNORA_LITE_BIN;
      else process.env.SPEC2AGENT_WEKNORA_LITE_BIN = prevBin;
      if (prevUrl === undefined) delete process.env.SPEC2AGENT_WEKNORA_LITE_URL;
      else process.env.SPEC2AGENT_WEKNORA_LITE_URL = prevUrl;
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
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-c16-dify-"));
    tempDirs.push(tmp);
    const dbPath = path.join(tmp, "kb.sqlite");
    const driver = new LocalSqliteFtsDriver(dbPath, tmp);
    const chunker = new AdaptiveChunkingStrategy();
    const embedding = new NoopBm25EmbeddingStrategy();

    try {
      await driver.ingest(
        {
          domain: "api",
          sourcePath: path.join(tmp, "orders.md"),
          rawContent: "# Orders API\n\nPOST /v1/orders creates a new checkout order with idempotency key.",
          processConfig: {},
        },
        embedding,
        chunker,
      );
      await driver.ingest(
        {
          domain: "design",
          sourcePath: path.join(tmp, "payments.md"),
          rawContent: "# Payments API\n\nPOST /v1/refunds refunds a settled payment transaction.",
          processConfig: {},
        },
        embedding,
        chunker,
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
          body: JSON.stringify({ knowledge_id: "api", query: "checkout" }),
        });
        expect(unauth.status).toBe(401);
        const unauthJson = (await unauth.json()) as { error_code: number };
        expect(unauthJson.error_code).toBe(1002);

        // 3. Authorized domain-isolated query (including top_k clamping > 50)
        const ok = await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer secret-dify-token",
          },
          body: JSON.stringify({
            knowledge_id: "api",
            query: "checkout order",
            retrieval_setting: { top_k: 999, score_threshold: 0 },
          }),
        });
        expect(ok.status).toBe(200);
        const okJson = (await ok.json()) as {
          records: Array<{ content: string; score: number; title: string; metadata: { domain: string } }>;
        };
        expect(okJson.records.length).toBeGreaterThan(0);
        expect(okJson.records.every((r) => r.metadata.domain === "api")).toBe(true);
        expect(okJson.records[0]!.content.toLowerCase()).toContain("order");

        // 4. High score_threshold filters out low-score hits cleanly
        const filtered = await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer secret-dify-token",
          },
          body: JSON.stringify({
            knowledge_id: "api",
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

  it("enforces Dify KB HTTP security guards: bind host, DNS rebinding Origin, rate limit, body cap, 400/404, and 500 redaction", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-c16-sec-"));
    tempDirs.push(tmp);
    const dbPath = path.join(tmp, "kb.sqlite");
    const driver = new LocalSqliteFtsDriver(dbPath, tmp);
    const embedding = new NoopBm25EmbeddingStrategy();

    try {
      // Non-loopback bind host refused without explicit allowNonLoopback
      await expect(
        startDifyExternalKbServer({
          driver,
          embedding,
          authToken: "secret-dify-token",
          host: "0.0.0.0",
          port: 0,
        }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

      const server = await startDifyExternalKbServer({
        driver,
        embedding,
        authToken: "secret-dify-token",
        port: 0,
        rateLimitPerMinute: 6,
      });

      try {
        // Non-loopback Origin rejected with 403
        const evilOrigin = await fetch(`${server.url}/health`, {
          headers: { Origin: "https://evil.example" },
        });
        expect(evilOrigin.status).toBe(403);

        // Unknown route returns 404
        const notFound = await fetch(`${server.url}/unknown`);
        expect(notFound.status).toBe(404);

        const authHeaders = {
          "Content-Type": "application/json",
          Authorization: "Bearer secret-dify-token",
        };

        // Malformed JSON -> 400
        const badJson = await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: authHeaders,
          body: "{not-json",
        });
        expect(badJson.status).toBe(400);

        // Non-object JSON array -> 400
        const arrJson = await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: authHeaders,
          body: "[]",
        });
        expect(arrJson.status).toBe(400);

        // Missing required fields -> 400
        const missingFields = await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ knowledge_id: "api" }),
        });
        expect(missingFields.status).toBe(400);

        // Oversized body (> 1 MiB) -> 413
        const oversized = await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ knowledge_id: "api", query: "x".repeat(1024 * 1024 + 64) }),
        });
        expect(oversized.status).toBe(413);

        // Trigger rate limit (calls 5 and 6 succeed/401, call 7 -> 429)
        await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ knowledge_id: "api", query: "test" }),
        });
        await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ knowledge_id: "api", query: "test" }),
        });
        const rateLimited = await fetch(`${server.url}/retrieval`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ knowledge_id: "api", query: "test" }),
        });
        expect(rateLimited.status).toBe(429);
        const rlJson = (await rateLimited.json()) as { error_code: number };
        expect(rlJson.error_code).toBe(1004);
      } finally {
        await server.close();
      }

      // Internal driver error returns generic 500 without leaking secrets
      const failingDriver = {
        id: "failing-driver",
        searchCandidates: async () => {
          throw new Error("Upstream failed with Bearer sk-top-secret-99999");
        },
      } as unknown as RagEngineDriver;

      const errServer = await startDifyExternalKbServer({
        driver: failingDriver,
        embedding,
        authToken: "secret-dify-token",
        port: 0,
      });
      try {
        const res = await fetch(`${errServer.url}/retrieval`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer secret-dify-token",
          },
          body: JSON.stringify({ knowledge_id: "api", query: "orders" }),
        });
        expect(res.status).toBe(500);
        const errBody = (await res.json()) as { error_code: number; error_msg: string };
        expect(errBody.error_code).toBe(2001);
        expect(errBody.error_msg).toBe("Internal retrieval error");
        expect(errBody.error_msg).not.toContain("sk-top-secret");
      } finally {
        await errServer.close();
      }
    } finally {
      await driver.close();
    }
  });

  it("fails closed on missing auth token or non-loopback host, and shuts down cleanly on SIGTERM via CLI", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-c16-cli-"));
    tempDirs.push(tmp);

    const noToken = await runCapture(["kb", "serve-dify", "--workdir", tmp, "--json"]);
    expect(noToken.code).toBe(8);
    expect(noToken.json.error.code).toBe("AUTH_REQUIRED");

    const nonLoopback = await runCapture([
      "kb",
      "serve-dify",
      "--workdir",
      tmp,
      "--auth-token",
      "cli-secret",
      "--host",
      "0.0.0.0",
      "--port",
      "0",
      "--json",
    ]);
    expect(nonLoopback.code).toBe(8);
    expect(nonLoopback.json.error.code).toBe("PERMISSION_DENIED");

    const timer = setTimeout(() => {
      process.emit("SIGTERM");
    }, 150);
    try {
      const lifecycle = await runCapture([
        "kb",
        "serve-dify",
        "--workdir",
        tmp,
        "--auth-token",
        "cli-secret",
        "--port",
        "0",
        "--embedding-engine",
        "noop",
        "--json",
      ]);
      expect(lifecycle.code).toBe(0);
      expect(String(lifecycle.json.data.endpoint)).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/retrieval$/);
    } finally {
      clearTimeout(timer);
    }
  });
});
