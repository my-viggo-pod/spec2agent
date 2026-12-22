import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";
import { runCli } from "../../src/cli/main.js";
import { AdaptiveChunkingStrategy } from "../../src/knowledge/chunker/adaptive-chunker.js";
import { WeKnoraLiteDriver } from "../../src/knowledge/driver/weknora-lite-driver.js";
import { NoopBm25EmbeddingStrategy } from "../../src/knowledge/embedding/noop-bm25-embedding-strategy.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

const tempDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all([
    ...tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
    ...servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.close(() => resolve());
        }),
    ),
  ]);
});

function createMemoryStreams() {
  let stdout = "";
  let stderr = "";
  return {
    streams: {
      stdout: { write: (c: string | Uint8Array) => ((stdout += String(c)), true) },
      stderr: { write: (c: string | Uint8Array) => ((stderr += String(c)), true) },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

describe("TC-03 & TC-11 RAG Export, Ingest, Reparse, Sync & Spec-Code Parity", () => {
  it("exports ChromaDB & JSONL with retrieval hints offline (degraded: bm25) and honors loopback embeddings (TC-03 & TC-11)", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc03-"));
    tempDirs.push(tmpDir);

    const specPath = path.join(tmpDir, "api.json");
    await fs.writeFile(
      specPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Users API", version: "1.0.0" },
        paths: {
          "/users": {
            post: {
              operationId: "createUser",
              summary: "Create user account",
              responses: { "201": { description: "Created" } },
            },
          },
        },
        components: {
          schemas: {
            User: { type: "object", properties: { id: { type: "string" } } },
          },
        },
      }),
      "utf8",
    );

    // A. 无嵌入端点 -> 不阻塞导出，正常产出 chroma.json + chunks.jsonl，并严格维持 meta.degraded === data.degraded === "bm25"
    const ragOutDir = path.join(tmpDir, "rag-bm25");
    const memNoEmbed = createMemoryStreams();
    const exitNoEmbed = await runCli(
      [
        "export-rag",
        "--workdir",
        tmpDir,
        "--input",
        specPath,
        "--emit",
        "both",
        "--with-retrieval-hints",
        "--output",
        ragOutDir,
        "--json",
      ],
      memNoEmbed.streams,
    );
    expect(exitNoEmbed).toBe(0);
    expect(memNoEmbed.getStderr()).toBe("");
    const envNoEmbed = JSON.parse(memNoEmbed.getStdout());
    expect(envNoEmbed.data.degraded).toBe("bm25");
    expect(envNoEmbed.meta.degraded).toBe("bm25");

    const chromaJson = JSON.parse(
      await fs.readFile(path.join(ragOutDir, "chroma.json"), "utf8"),
    );
    expect(chromaJson.ids).toHaveLength(2);
    expect(chromaJson.embeddings).toBeNull();
    expect(chromaJson.metadatas[0].chunkType).toBe("endpoint");
    expect(chromaJson.metadatas[0].relatedEndpoints).toContain("POST /users");
    expect(chromaJson.metadatas[0].weight).toBeGreaterThan(0);

    const jsonlLines = (await fs.readFile(path.join(ragOutDir, "chunks.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(jsonlLines).toHaveLength(2);

    // B. 本机 loopback 自托管嵌入端点（TC-11: embedding_model_id 生效，无外呼）
    let receivedModel = "";
    const embServer = http.createServer((req, res) => {
      if (req.url === "/v1/embeddings" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body) as { model: string; input: string[] };
          receivedModel = parsed.model;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              data: parsed.input.map((_t, idx) => ({
                index: idx,
                embedding: [0.5, 0.25, 0.125],
              })),
            }),
          );
        });
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => embServer.listen(0, "127.0.0.1", resolve));
    servers.push(embServer);
    const addr = embServer.address() as { port: number };

    const ragVecDir = path.join(tmpDir, "rag-vec");
    const memVec = createMemoryStreams();
    const exitVec = await runCli(
      [
        "export-rag",
        "--workdir",
        tmpDir,
        "--input",
        specPath,
        "--emit",
        "chroma",
        "--embedding",
        "qwen3-embedding-local",
        "--embedding-url",
        `http://127.0.0.1:${addr.port}/v1`,
        "--output",
        ragVecDir,
        "--json",
      ],
      memVec.streams,
    );
    expect(exitVec).toBe(0);
    const envVec = JSON.parse(memVec.getStdout());
    expect(receivedModel).toBe("qwen3-embedding-local");
    expect(envVec.data.degraded).toBeNull();
    expect(envVec.meta.degraded).toBeNull();

    const chromaVec = JSON.parse(
      await fs.readFile(path.join(ragVecDir, "chroma.json"), "utf8"),
    );
    expect(chromaVec.embeddings).toHaveLength(2);
    expect(chromaVec.embeddings[0]).toEqual([0.5, 0.25, 0.125]);
  });

  it("supports idempotent ingest, --reparse config inheritance, domain isolation & kb sync cursors", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-ingest-"));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, "kb.sqlite");
    const docPath = path.join(tmpDir, "guide.md");
    await fs.writeFile(
      docPath,
      "# Auth Guide\n\n## Login Flow\n\nPOST /auth/login issues a local session token.\n",
      "utf8",
    );

    // 1. 不兼容域 chunkType 拒绝 + --source 逃逸 --workdir 拦截
    const memBadType = createMemoryStreams();
    expect(
      await runCli(
        [
          "ingest",
          "--workdir",
          tmpDir,
          "--source",
          docPath,
          "--domain",
          "api",
          "--chunk-types",
          "patent",
          "--json",
        ],
        memBadType.streams,
      ),
    ).toBe(2);

    const memEscape = createMemoryStreams();
    expect(
      await runCli(
        [
          "ingest",
          "--workdir",
          tmpDir,
          "--source",
          "/etc/passwd",
          "--domain",
          "design",
          "--json",
        ],
        memEscape.streams,
      ),
    ).toBe(8);

    // 2. 首次 ingest 成功入库
    const memIn1 = createMemoryStreams();
    expect(
      await runCli(
        [
          "ingest",
          "--workdir",
          tmpDir,
          "--db",
          dbPath,
          "--source",
          docPath,
          "--domain",
          "design",
          "--chunk-types",
          "heading",
          "--parent-child",
          "--json",
        ],
        memIn1.streams,
      ),
    ).toBe(0);
    const in1 = JSON.parse(memIn1.getStdout());
    expect(in1.data.parseStatus).toBe("indexed");
    expect(in1.data.deduplicated).toBe(false);
    expect(in1.meta.degraded).toBe("bm25");
    const docId = in1.data.docId as string;

    // 3. 重复 ingest 幂等去重
    const memIn2 = createMemoryStreams();
    expect(
      await runCli(
        [
          "ingest",
          "--workdir",
          tmpDir,
          "--db",
          dbPath,
          "--source",
          docPath,
          "--domain",
          "design",
          "--json",
        ],
        memIn2.streams,
      ),
    ).toBe(0);
    expect(JSON.parse(memIn2.getStdout()).data.deduplicated).toBe(true);

    // 4. --reparse 继承原始 process_config (chunkTypes: ["heading"], parentChild: true)
    const memReparse = createMemoryStreams();
    expect(
      await runCli(
        [
          "ingest",
          "--workdir",
          tmpDir,
          "--db",
          dbPath,
          "--reparse",
          docId,
          "--json",
        ],
        memReparse.streams,
      ),
    ).toBe(0);
    const reparseEnv = JSON.parse(memReparse.getStdout());
    expect(reparseEnv.data.reparsed).toBe(true);
    expect(reparseEnv.data.processConfig.parentChild).toBe(true);
    expect(reparseEnv.data.processConfig.chunkTypes).toEqual(["heading"]);

    // 5. kb sync 增量游标推进，第二次带 --since cursor 返回 0 更新
    const syncDir1 = path.join(tmpDir, "sync1");
    const memSync1 = createMemoryStreams();
    expect(
      await runCli(
        [
          "kb",
          "sync",
          "--workdir",
          tmpDir,
          "--db",
          dbPath,
          "--domain",
          "design",
          "--target",
          syncDir1,
          "--json",
        ],
        memSync1.streams,
      ),
    ).toBe(0);
    const sync1 = JSON.parse(memSync1.getStdout());
    expect(sync1.data.added + sync1.data.updated).toBeGreaterThanOrEqual(1);
    expect(sync1.meta.degraded).toBe("bm25");

    const syncDir2 = path.join(tmpDir, "sync2");
    const memSync2 = createMemoryStreams();
    expect(
      await runCli(
        [
          "kb",
          "sync",
          "--workdir",
          tmpDir,
          "--db",
          dbPath,
          "--domain",
          "design",
          "--since",
          sync1.data.cursor,
          "--target",
          syncDir2,
          "--json",
        ],
        memSync2.streams,
      ),
    ).toBe(0);
    const sync2 = JSON.parse(memSync2.getStdout());
    expect(sync2.data.added).toBe(0);
    expect(sync2.data.updated).toBe(0);
  });

  it("interoperates with WeKnora-lite /api/v1 protocol over loopback HTTP", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-wk-"));
    tempDirs.push(tmpDir);

    const seenRoutes: string[] = [];
    const wkServer = http.createServer((req, res) => {
      seenRoutes.push(`${req.method} ${req.url}`);
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        if (req.url === "/api/v1/auth/register") {
          res.end(JSON.stringify({ success: true }));
          return;
        }
        if (req.url === "/api/v1/auth/login") {
          res.end(JSON.stringify({ success: true, token: "wk-jwt-test" }));
          return;
        }
        if (req.url === "/api/v1/knowledge-bases" && req.method === "GET") {
          res.end(JSON.stringify({ success: true, data: [] }));
          return;
        }
        if (req.url === "/api/v1/knowledge-bases" && req.method === "POST") {
          res.end(JSON.stringify({ success: true, data: { id: "kb-wk-1" } }));
          return;
        }
        if (req.url === "/api/v1/knowledge-bases/kb-wk-1/knowledge/manual") {
          res.end(
            JSON.stringify({
              success: true,
              data: { id: "doc-wk-1", parse_status: "indexed", deduplicated: false },
            }),
          );
          return;
        }
        if (req.url === "/api/v1/knowledge/doc-wk-1/reparse") {
          const parsed = JSON.parse(body || "{}") as { process_config?: unknown };
          res.end(
            JSON.stringify({
              success: true,
              data: {
                id: "doc-wk-1",
                kb_id: "kb-wk-1",
                domain: "api",
                parse_status: "indexed",
                chunk_count: 1,
                process_config: parsed.process_config,
              },
            }),
          );
          return;
        }
        if (req.url?.startsWith("/api/v1/knowledge-bases/kb-wk-1/sync")) {
          res.end(
            JSON.stringify({
              success: true,
              data: {
                added: 1,
                updated: 0,
                invalidated: 0,
                cursor: "1",
                degraded: "bm25",
                chunks: [{ id: "c1", text: "POST /ping" }],
              },
            }),
          );
          return;
        }
        res.end(JSON.stringify({ success: true }));
      });
    });

    await new Promise<void>((resolve) => wkServer.listen(0, "127.0.0.1", resolve));
    servers.push(wkServer);
    const addr = wkServer.address() as { port: number };

    const driver = new WeKnoraLiteDriver({
      baseUrl: `http://127.0.0.1:${addr.port}`,
      workdir: tmpDir,
    });
    const chunker = new AdaptiveChunkingStrategy();
    const emb = new NoopBm25EmbeddingStrategy();

    const ingested = await driver.ingest(
      {
        sourcePath: path.join(tmpDir, "api.json"),
        domain: "api",
        rawContent: "# Ping\nGET /ping health",
        processConfig: { chunkTypes: ["doc"], embeddingModelId: "bge-m3" },
      },
      emb,
      chunker,
    );
    expect(ingested.kbId).toBe("kb-wk-1");
    expect(ingested.docId).toBe("doc-wk-1");

    const reparsed = await driver.reparse("doc-wk-1", emb, chunker);
    expect(reparsed.reparsed).toBe(true);
    expect(reparsed.processConfig.embeddingModelId).toBe("bge-m3");

    const synced = await driver.sync("api", path.join(tmpDir, "wk-sync"));
    expect(synced.added).toBe(1);
    expect(synced.degraded).toBe("bm25");
    expect(seenRoutes).toContain("POST /api/v1/knowledge-bases");
  });

  it.skipIf(!hasSpecRepo())("matches knowledge/kb-ingest-and-store spec (Spec-Code Parity)", async () => {
    const specRoot =
      process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
    const active = path.join(
      specRoot,
      "openspec/changes/add-rag-weknora-ingest-and-export/specs/knowledge/kb-ingest-and-store/spec.md",
    );
    const main = path.join(
      specRoot,
      "openspec/specs/knowledge/kb-ingest-and-store/spec.md",
    );
    const specText = await fs.readFile(fsSync.existsSync(main) ? main : active, "utf8");
    expect(specText).toContain("ChunkingStrategy");
    expect(specText).toContain("EmbeddingStrategy");
    expect(specText).toContain("RagEngineDriver");
    expect(specText).toContain("WeKnoraLiteDriver");
    expect(specText).toContain("--emit chroma|jsonl|both");
  });
});
