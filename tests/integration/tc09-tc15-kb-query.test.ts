import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";
import { AdaptiveChunkingStrategy } from "../../src/knowledge/chunker/adaptive-chunker.js";
import { LocalSqliteFtsDriver } from "../../src/knowledge/driver/local-sqlite-fts-driver.js";
import { WeKnoraLiteDriver } from "../../src/knowledge/driver/weknora-lite-driver.js";
import { runKbQuery } from "../../src/knowledge/retrieval/query-service.js";
import { WeightedRrfRetrievalStrategy } from "../../src/knowledge/retrieval/weighted-rrf-strategy.js";
import type { EmbeddingStrategy, SearchCandidate } from "../../src/knowledge/types.js";
import { runCapture } from "../helpers-cli.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const tempDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all([
    ...tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
    ...servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))),
  ]);
});

async function mkTmp(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc09-"));
  tempDirs.push(d);
  return d;
}

const cand = (id: string): SearchCandidate => ({
  chunkId: id, docId: "d", domain: "api", chunkType: "doc", text: id, sourcePath: "s.md", rawScore: 0,
});

describe("C08 RetrievalStrategy (weighted RRF)", () => {
  it("dual-path chunk outranks single-path chunk; keyword_weight 0.3 applies", () => {
    const s = new WeightedRrfRetrievalStrategy();
    const out = s.fuse(
      { keyword: [cand("a"), cand("b")], vector: [cand("b"), cand("c")], vectorAvailable: true },
      { topK: 3, keywordWeight: 0.3, rrfK: 60 },
    );
    expect(out.degraded).toBeNull();
    expect(out.hits[0]!.chunkId).toBe("b");
    const expectedB = 0.3 / 62 + 0.7 / 61;
    expect(out.hits[0]!.score).toBeCloseTo(expectedB, 10);
    expect(out.hits.map((h) => h.chunkId)).toEqual(["b", "c", "a"]);
  });

  it("degrades to bm25 when vectors unavailable", () => {
    const s = new WeightedRrfRetrievalStrategy();
    const out = s.fuse(
      { keyword: [cand("a")], vector: [], vectorAvailable: false },
      { topK: 3, keywordWeight: 0.3, rrfK: 60 },
    );
    expect(out.degraded).toBe("bm25");
    expect(out.hits[0]!.citation.ref).toBe("a");
  });
});

describe("TC-09 / TC-15 kb query CLI", () => {
  it("BM25 fallback, domain isolation, citations, chunk-type validation, KB_UNAVAILABLE", async () => {
    const tmp = await mkTmp();
    const apiDoc = path.join(tmp, "api.md");
    const designDoc = path.join(tmp, "design.md");
    await fs.writeFile(apiDoc, "# Pets\n\n## Create pet\n\nPOST /pets creates a pet with shared keyword zebra.\n", "utf8");
    await fs.writeFile(designDoc, "# Design\n\n## Architecture\n\nThe zebra module handles layout rendering.\n\n## 中文章节\n\n向量检索降级到全文检索。\n", "utf8");

    // 空库 -> KB_UNAVAILABLE / exit 4 / retryable
    const empty = await runCapture(["kb", "query", "--workdir", tmp, "--q", "zebra", "--domain", "api", "--json"]);
    expect(empty.code).toBe(4);
    expect(empty.stdout).toBe("");
    expect(empty.json.error.code).toBe("KB_UNAVAILABLE");
    expect(empty.json.error.retryable).toBe(true);

    for (const [doc, domain] of [[apiDoc, "api"], [designDoc, "design"]] as const) {
      const r = await runCapture(["ingest", "--workdir", tmp, "--source", doc, "--domain", domain, "--json"]);
      expect(r.code).toBe(0);
    }

    const q = await runCapture(["kb", "query", "--workdir", tmp, "--q", "zebra", "--domain", "design", "--json"]);
    expect(q.code).toBe(0);
    expect(q.stderr).toBe("");
    expect(q.json.data.degraded).toBe("bm25");
    expect(q.json.meta.degraded).toBe("bm25");
    expect(q.json.data.hits.length).toBeGreaterThan(0);
    expect(q.json.data.citations.length).toBe(q.json.data.hits.length);
    for (const h of q.json.data.hits) {
      expect(h.text).toContain("zebra");
      expect(h.citation.source).toContain("design.md");
      expect(h.citation.ref.length).toBeGreaterThan(0);
    }
    expect(q.json.data.queryId).toMatch(/^q-[0-9a-f]{12}$/);

    // 域隔离：api 域不得返回 design 文本
    const qa = await runCapture(["kb", "query", "--workdir", tmp, "--q", "zebra", "--domain", "api", "--json"]);
    expect(qa.json.data.hits.every((h: any) => h.citation.source.includes("api.md"))).toBe(true);

    // CJK 回退
    const cjk = await runCapture(["kb", "query", "--workdir", tmp, "--q", "全文检索", "--domain", "design", "--json"]);
    expect(cjk.code).toBe(0);
    expect(cjk.json.data.hits.length).toBeGreaterThan(0);

    // 不兼容 chunk type / 非法 domain / 缺 --q / 注入式查询
    const badType = await runCapture(["kb", "query", "--workdir", tmp, "--q", "zebra", "--domain", "design", "--chunk-types", "endpoint", "--json"]);
    expect(badType.code).toBe(2);
    const badDomain = await runCapture(["kb", "query", "--workdir", tmp, "--q", "zebra", "--domain", "nope", "--json"]);
    expect(badDomain.code).toBe(2);
    const noQ = await runCapture(["kb", "query", "--workdir", tmp, "--domain", "api", "--json"]);
    expect(noQ.code).not.toBe(0);
    const inj = await runCapture(["kb", "query", "--workdir", tmp, "--q", 'zebra" OR NEAR(', "--domain", "design", "--json"]);
    expect(inj.code).toBe(0);

    // top-k 限制
    const top1 = await runCapture(["kb", "query", "--workdir", tmp, "--q", "zebra module layout", "--domain", "design", "--top-k", "1", "--json"]);
    expect(top1.json.data.hits.length).toBe(1);
  });

  it("uses vector path when stored embeddings + query embedding exist (no degraded)", async () => {
    const tmp = await mkTmp();
    const db = path.join(tmp, ".spec2agent/kb/v.sqlite");
    const driver = new LocalSqliteFtsDriver(db, tmp);
    const emb: EmbeddingStrategy = {
      id: "fake",
      embedBatch: async (req) => ({
        embeddings: req.texts.map((t) => (t.includes("alpha") ? [1, 0] : [0, 1])),
        modelId: "fake-model",
        dimensions: 2,
        degraded: null,
      }),
    };
    await driver.ingest(
      {
        sourcePath: "v.md",
        domain: "design",
        rawContent: "# A\n\nalpha apple content here.\n\n# B\n\nbeta banana content here.\n",
        processConfig: { embeddingModelId: "fake-model" },
      },
      emb,
      new AdaptiveChunkingStrategy(),
    );
    const out = await runKbQuery({ driver, embedding: emb, query: "alpha", domain: "design" });
    expect(out.degraded).toBeNull();
    expect(out.hits[0]!.text).toContain("alpha");
    await driver.close();
  });

  it("WeKnoraLiteDriver maps /api/v1/knowledge-search results with server-side fusion", async () => {
    const tmp = await mkTmp();
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push(`${req.method} ${req.url}`);
        res.writeHead(200, { "Content-Type": "application/json" });
        if (req.url === "/api/v1/auth/login") return void res.end(JSON.stringify({ token: "t" }));
        if (req.url === "/api/v1/knowledge-bases") return void res.end(JSON.stringify({ data: [{ id: "kb1", name: "spec2agent-api" }] }));
        if (req.url === "/api/v1/knowledge-search") {
          expect(JSON.parse(body).knowledge_base_id).toBe("kb1");
          return void res.end(JSON.stringify({ data: [
            { id: "c1", content: "hello", knowledge_id: "k1", knowledge_filename: "a.md", chunk_index: 3, score: 0.9, match_type: "vector" },
            { id: "c2", content: "world", knowledge_id: "k1", knowledge_filename: "a.md", chunk_index: 4, score: 0.5, match_type: "keyword" },
          ] }));
        }
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    const port = (server.address() as { port: number }).port;
    const driver = new WeKnoraLiteDriver({ workdir: tmp, baseUrl: `http://127.0.0.1:${port}` });
    const out = await runKbQuery({ driver, query: "hello", domain: "api" });
    expect(out.degraded).toBeNull();
    expect(out.hits.map((h) => h.chunkId)).toEqual(["c1", "c2"]);
    expect(out.hits[0]!.citation).toEqual({ source: "a.md", ref: "chunk-3" });
    expect(seen).toContain("POST /api/v1/knowledge-search");
    await driver.close();
  });

  it.skipIf(!hasSpecRepo())("matches knowledge/kb-query-routing spec (Spec-Code Parity)", async () => {
    const specRoot = process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
    const active = path.join(specRoot, "openspec/changes/add-rag-query-routing-and-bm25/specs/knowledge/kb-query-routing/spec.md");
    const main = path.join(specRoot, "openspec/specs/knowledge/kb-query-routing/spec.md");
    const text = await fs.readFile(fsSync.existsSync(main) ? main : active, "utf8");
    for (const kw of ["RetrievalStrategy", "WeightedRrfRetrievalStrategy", "retrieval.keyword_weight", "KB_UNAVAILABLE", "citations"]) {
      expect(text).toContain(kw);
    }
  });
});
