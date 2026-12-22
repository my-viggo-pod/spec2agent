import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runPackagePipeline } from "../../src/assets/packager/package-pipeline.js";
import { buildDescribeManifest } from "../../src/cli/commands/describe-cmd.js";
import { runDoctorChecks } from "../../src/cli/commands/doctor-cmd.js";
import { createDefaultDispatcher } from "../../src/cli/main.js";
import { WireError } from "../../src/core/exit-codes.js";
import { buildDocumentFromMarkdown } from "../../src/ingestion/doc-parser/parsers/shared.js";
import {
  normalizeDifyScore,
  startDifyExternalKbServer,
} from "../../src/knowledge/dify-external-kb-server.js";
import { NoopBm25EmbeddingStrategy } from "../../src/knowledge/embedding/noop-bm25-embedding-strategy.js";
import type { RagEngineDriver } from "../../src/knowledge/types.js";
import { generatePytestSuite } from "../../src/verification/eval-generator.js";
import { startLocalMockServer } from "../../src/verification/mock-server.js";
import type { MockBundle } from "../../src/verification/types.js";
import { runCapture } from "../helpers-cli.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

describe("TC-25 Issue #26: Tier-1 clients, doctor, Dify score normalization, and pipeline fixes", () => {
  it("runs spec2agent doctor offline, detects Node version, and never leaks env secret values", async () => {
    const secretValue = "sk-super-secret-do-not-leak-999";
    const report = runDoctorChecks({
      platform: "linux",
      nodeVersion: "22.14.0",
      packageRoot: "/nonexistent/pkg",
      env: { OPENAI_API_KEY: secretValue, PATH: "" },
      existsSync: () => false,
    });
    expect(report.healthy).toBe(true);
    expect(report.checks.find((c) => c.name === "node")?.status).toBe("ok");
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(secretValue);

    const oldNodeReport = runDoctorChecks({
      platform: "win32",
      nodeVersion: "18.20.4",
      packageRoot: "C:\\nonexistent\\pkg",
      env: {},
      existsSync: () => false,
    });
    expect(oldNodeReport.healthy).toBe(false);
    expect(oldNodeReport.checks.find((c) => c.name === "node")?.status).toBe("fail");

    // CLI invocation via runCapture
    const cliRes = await runCapture(["doctor", "--json"]);
    expect(cliRes.code).toBe(0);
    expect(cliRes.json.ok).toBe(true);
    expect(Array.isArray(cliRes.json.data?.checks)).toBe(true);
  });

  it("emits claude-mcp.json, github-mcp.json, API_BASE_URL, and dynamic skills-batch clients", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc25-pkg-"));
    tempDirs.push(tmp);
    const specPath = path.join(tmp, "api.json");
    await fs.writeFile(
      specPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Demo API", version: "1.0.0" },
        servers: [{ url: "https://api.example.com" }],
        paths: {
          "/items": {
            get: {
              operationId: "listItems",
              summary: "List items",
              responses: { "200": { description: "ok" } },
            },
          },
        },
        provenance: {
          artifactId: "spec-demo",
          sourcePath: specPath,
          contentHash: `sha256:${"a".repeat(64)}`,
          producer: "tc25",
          producedAt: "2026-12-21T00:00:00Z",
          pageOrLineRef: "L1",
        },
      }),
      "utf8",
    );

    const outDir = path.join(tmp, "out");
    const res = await runPackagePipeline({
      inputPath: specPath,
      workdir: tmp,
      outputDir: outDir,
      emitSkill: true,
      emitMcp: true,
      clients: ["claude", "github"],
    });
    expect(res.parity?.ok).toBe(true);

    const claudeJson = JSON.parse(await fs.readFile(path.join(outDir, "claude-mcp.json"), "utf8")) as {
      mcpServers: Record<string, { command: string; env?: Record<string, string> }>;
    };
    const githubJson = JSON.parse(await fs.readFile(path.join(outDir, "github-mcp.json"), "utf8")) as {
      mcpServers: Record<string, { type: string; command: string; env?: Record<string, string> }>;
    };
    const batchJson = JSON.parse(await fs.readFile(path.join(outDir, "skills-batch.json"), "utf8")) as {
      items: Array<{ clients: string[] }>;
    };

    expect(claudeJson.mcpServers["demo-api"]?.command).toBe("node");
    expect(claudeJson.mcpServers["demo-api"]?.env?.API_BASE_URL).toBe("https://api.example.com");
    expect("toolNames" in claudeJson).toBe(false);
    expect(githubJson.mcpServers["demo-api"]?.type).toBe("local");
    expect(githubJson.mcpServers["demo-api"]?.command).toBe("node");
    expect(githubJson.mcpServers["demo-api"]?.env?.API_BASE_URL).toBe("https://api.example.com");
    expect("toolNames" in githubJson).toBe(false);
    const expectedToolNames = res.tools.map((t) => t.name);
    expect(expectedToolNames).toHaveLength(1);
    expect(batchJson.items[0]?.clients).toEqual(["claude", "github"]);
  });

  it("aligns describe manifest flags for mcp, kb serve-dify, kb query, lint, and doctor", () => {
    const manifest = buildDescribeManifest(createDefaultDispatcher());
    expect(manifest.mcpTools).toHaveLength(13);
    expect(manifest.mcpTools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["spec2agent_lint", "spec2agent_doctor"]),
    );

    const mcpCmd = manifest.commands.find((c) => c.name === "mcp");
    expect(mcpCmd?.flags.find((f) => f.name === "--port")?.default).toBe(3800);
    expect(mcpCmd?.flags.some((f) => f.name === "--auth-token")).toBe(true);

    const difyCmd = manifest.commands.find((c) => c.name === "kb serve-dify");
    expect(difyCmd?.flags.find((f) => f.name === "--port")?.default).toBe(3810);
    expect(difyCmd?.flags.map((f) => f.name)).toEqual(
      expect.arrayContaining([
        "--allow-non-loopback",
        "--auth-token",
        "--embedding",
        "--embedding-url",
        "--embedding-engine",
      ]),
    );

    const kbQueryCmd = manifest.commands.find((c) => c.name === "kb query");
    expect(kbQueryCmd?.flags.map((f) => f.name)).toEqual(
      expect.arrayContaining(["--embedding", "--embedding-url"]),
    );
  });

  it("normalizes Dify RRF scores into [0, 1] and maps KB_UNAVAILABLE to HTTP 404 (error_code 2002)", async () => {
    // Raw RRF top-1 score is ~1/61 ≈ 0.01639; normalized should be close to 1.0 (well above 0.5)
    expect(normalizeDifyScore(1 / 61)).toBeGreaterThan(0.95);
    expect(normalizeDifyScore(0)).toBe(0);
    expect(normalizeDifyScore(1.5)).toBeLessThanOrEqual(1);

    const stubDriver: RagEngineDriver = {
      id: "local-sqlite",
      ingest: async () => {
        throw new Error("not used");
      },
      reparse: async () => {
        throw new Error("not used");
      },
      sync: async () => {
        throw new Error("not used");
      },
      searchCandidates: async (req) => {
        if (req.domain === "intel") {
          throw new WireError("KB_UNAVAILABLE", "Knowledge base 'intel' not found");
        }
        return {
          keyword: [
            {
              chunkId: "c1",
              docId: "d1",
              domain: req.domain,
              chunkType: "endpoint",
              sourcePath: "api.md",
              text: "POST /v1/orders",
              rawScore: 10,
            },
          ],
          vector: [],
          vectorAvailable: false,
        };
      },
      close: async () => {},
    };

    const srv = await startDifyExternalKbServer({
      driver: stubDriver,
      embedding: new NoopBm25EmbeddingStrategy(),
      port: 0,
      authToken: "tc25-token",
    });

    try {
      const okResp = await fetch(`${srv.url}/retrieval`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tc25-token",
        },
        body: JSON.stringify({
          knowledge_id: "api",
          query: "orders",
          retrieval_setting: { top_k: 5, score_threshold: 0.5 },
        }),
      });
      expect(okResp.status).toBe(200);
      const okJson = (await okResp.json()) as { records: Array<{ score: number }> };
      expect(okJson.records).toHaveLength(1);
      expect(okJson.records[0]!.score).toBeGreaterThan(0.95);
      expect(okJson.records[0]!.score).toBeLessThanOrEqual(1);

      const missingResp = await fetch(`${srv.url}/retrieval`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tc25-token",
        },
        body: JSON.stringify({
          knowledge_id: "intel",
          query: "missing",
          retrieval_setting: { top_k: 5, score_threshold: 0 },
        }),
      });
      expect(missingResp.status).toBe(404);
      const missingJson = (await missingResp.json()) as { error_code: number };
      expect(missingJson.error_code).toBe(2002);
    } finally {
      await srv.close();
    }
  });

  it("extracts endpoints in buildDocumentFromMarkdown, prioritizes static mock routes, skips 204 body, and normalizes nullable schemas", async () => {
    const doc = buildDocumentFromMarkdown({
      inputPath: "/tmp/spec.xml",
      format: "xml",
      markdown: "# API\n\nGET /v1/users/me\nDELETE /v1/users/{id}\n",
      producer: "spec2agent/test",
      contentHash: `sha256:${"b".repeat(64)}`,
    });
    expect(doc.extractedEndpoints?.length).toBeGreaterThanOrEqual(2);

    const bundle: MockBundle = {
      schemaVersion: "1.0",
      apiTitle: "Users API",
      apiVersion: "1.0.0",
      endpointCount: 3,
      mockSetsPerEndpoint: 1,
      contentHash: `sha256:${"d".repeat(64)}`,
      endpoints: [
        {
          operationId: "getUserById",
          method: "GET",
          path: "/v1/users/{id}",
          tag: "users",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" }, example: "42" }],
          scenarios: [
            { kind: "200", statusCode: 200, contentType: "application/json", body: { route: "by-id" }, source: "schema_faker" },
          ],
        },
        {
          operationId: "getCurrentUser",
          method: "GET",
          path: "/v1/users/me",
          tag: "users",
          parameters: [],
          scenarios: [
            { kind: "200", statusCode: 200, contentType: "application/json", body: { route: "me" }, source: "schema_faker" },
          ],
        },
        {
          operationId: "deleteUser",
          method: "DELETE",
          path: "/v1/users/{id}",
          tag: "users",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" }, example: "42" }],
          scenarios: [
            { kind: "200", statusCode: 204, contentType: "application/json", body: null, source: "schema_faker" },
          ],
        },
      ],
    };

    const mockSrv = await startLocalMockServer({ bundle, port: 0 });
    try {
      const meResp = await fetch(`${mockSrv.url}/v1/users/me`);
      expect(meResp.status).toBe(200);
      expect(await meResp.json()).toEqual({ route: "me" });

      const byIdResp = await fetch(`${mockSrv.url}/v1/users/42`);
      expect(byIdResp.status).toBe(200);
      expect(await byIdResp.json()).toEqual({ route: "by-id" });

      const delResp = await fetch(`${mockSrv.url}/v1/users/42`, { method: "DELETE" });
      expect(delResp.status).toBe(204);
      expect(await delResp.text()).toBe("");
    } finally {
      await mockSrv.close();
    }

    const evalDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc25-eval-"));
    tempDirs.push(evalDir);
    await generatePytestSuite(bundle, { outputDir: evalDir, target: "mock" });
    const conftest = await fs.readFile(path.join(evalDir, "conftest.py"), "utf8");
    const usersTest = await fs.readFile(path.join(evalDir, "test_users.py"), "utf8");
    expect(conftest).toContain("_normalize_openapi_schema");
    expect(conftest).toContain('node.get("nullable") is True');
    expect(usersTest).not.toContain("limit=0");
  });
});
