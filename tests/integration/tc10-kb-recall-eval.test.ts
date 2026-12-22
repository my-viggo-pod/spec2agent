import fsSync from "node:fs";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";
import { AdaptiveChunkingStrategy } from "../../src/knowledge/chunker/adaptive-chunker.js";
import { attributeMiss } from "../../src/knowledge/eval/attribution.js";
import { parseQaDataset } from "../../src/knowledge/eval/dataset.js";
import { scoreQuery } from "../../src/knowledge/eval/metrics.js";
import { runCapture } from "../helpers-cli.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe("C09 metrics", () => {
  const exp = { chunkIds: [], sources: [], evidence: ["alpha"] };
  const mk = (id: string, text: string) => ({ chunkId: id, text, sourcePath: "s.md" });

  it("computes MRR / NDCG / MAP deterministically", () => {
    const s = scoreQuery([mk("1", "x"), mk("2", "alpha here"), mk("3", "y")], exp, 5);
    expect(s.hit).toBe(true);
    expect(s.mrr).toBeCloseTo(0.5, 10);
    expect(s.precision).toBeCloseTo(1 / 3, 10);
    expect(s.recall).toBe(1);
    expect(s.ndcg3).toBeCloseTo(1 / Math.log2(3), 10);
    expect(s.ap).toBeCloseTo(0.5, 10);
    const miss = scoreQuery([mk("1", "x")], exp, 5);
    expect(miss.hit).toBe(false);
    expect(miss.mrr).toBe(0);
  });

  it("rejects malformed dataset", () => {
    expect(() => parseQaDataset("not json")).toThrow(/valid JSON/);
    expect(() => parseQaDataset('{"expected":{"evidence":["a"]}}')).toThrow(/invalid/);
    expect(() => parseQaDataset('{"question":"q","expected":{}}')).toThrow(/empty expected/);
  });
});

describe("C09 cascade attribution", () => {
  const chunker = new AdaptiveChunkingStrategy();
  const qa = { question: "q", expected: { chunkIds: [], sources: [], evidence: ["needle"] } };

  it("ocr_error when evidence missing from low-confidence source", () => {
    const content = {
      documents: [{ docId: "d1", sourcePath: "scan.pdf", rawContent: { pages: [{ confidence: 0.4 }] }, processConfig: {} }],
      chunks: [],
    };
    expect(attributeMiss(qa, content, chunker, "design").category).toBe("ocr_error");
  });

  it("unknown when evidence missing but confidence fine", () => {
    const content = {
      documents: [{ docId: "d1", sourcePath: "a.md", rawContent: "nothing", processConfig: {} }],
      chunks: [],
    };
    expect(attributeMiss(qa, content, chunker, "design").category).toBe("unknown");
  });

  it("chunking_loss when evidence in source but not in chunks", () => {
    const content = {
      documents: [{ docId: "d1", sourcePath: "a.md", rawContent: "# H\n\nneedle inside", processConfig: {} }],
      chunks: [{ chunkId: "c", docId: "d1", domain: "design", chunkType: "heading", text: "other", sourcePath: "a.md", rawScore: 0 }],
    };
    const a = attributeMiss(qa, content, chunker, "design");
    expect(a.category).toBe("chunking_loss");
    expect(Array.isArray(a.tierRejections)).toBe(true);
  });

  it("embedding_miss when evidence is indexed but not retrieved", () => {
    const content = {
      documents: [{ docId: "d1", sourcePath: "a.md", rawContent: "needle", processConfig: {} }],
      chunks: [{ chunkId: "c", docId: "d1", domain: "design", chunkType: "doc", text: "needle", sourcePath: "a.md", rawScore: 0 }],
    };
    expect(attributeMiss(qa, content, chunker, "design").category).toBe("embedding_miss");
  });
});

describe("TC-10 kb recall-test CLI", () => {
  it("reports metrics, missed items, attribution; read-only; Chinese QA; ingest auto-trigger", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc10-"));
    tempDirs.push(tmp);
    const doc = path.join(tmp, "design.md");
    await fs.writeFile(doc, "# 设计\n\n## 检索\n\n向量检索不可用时降级到全文检索。\n\n## 渲染\n\nzebra renderer draws layout.\n", "utf8");
    const dataset = path.join(tmp, "qa.jsonl");
    await fs.writeFile(
      dataset,
      [
        JSON.stringify({ question: "向量检索 降级 全文检索", expected: { evidence: ["全文检索"] } }),
        JSON.stringify({ question: "completely unrelated query words", expected: { evidence: ["zebra"] } }),
      ].join("\n") + "\n",
      "utf8",
    );

    const ing = await runCapture(["ingest", "--workdir", tmp, "--source", doc, "--domain", "design", "--recall-dataset", dataset, "--json"]);
    expect(ing.code).toBe(0);
    expect(ing.json.data.recallTest.totalQueries).toBe(2);
    expect(ing.json.data.recallTest.metrics.hitRate).toBe(0.5);

    const dbFile = path.join(tmp, ".spec2agent/kb/spec2agent-kb.sqlite");
    const hashBefore = crypto.createHash("sha256").update(await fs.readFile(dbFile)).digest("hex");

    const r = await runCapture(["kb", "recall-test", "--workdir", tmp, "--domain", "design", "--dataset", dataset, "--with-attribution", "--json"]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.json.data.metrics.hitRate).toBe(0.5);
    expect(r.json.data.degraded).toBe("bm25");
    expect(r.json.meta.degraded).toBe("bm25");
    expect(r.json.data.missed).toHaveLength(1);
    expect(r.json.data.missed[0].attribution.category).toBe("embedding_miss");
    expect(r.json.data.attribution.counts.embedding_miss).toBe(1);

    const plain = await runCapture(["kb", "recall-test", "--workdir", tmp, "--domain", "design", "--dataset", dataset, "--json"]);
    expect(plain.json.data.missed[0].attribution).toBeUndefined();

    // 只读校验：评测前后 SQLite 主文件哈希一致
    const hashAfter = crypto.createHash("sha256").update(await fs.readFile(dbFile)).digest("hex");
    expect(hashAfter).toBe(hashBefore);
    const again = await runCapture(["ingest", "--workdir", tmp, "--source", doc, "--domain", "design", "--json"]);
    expect(again.json.data.deduplicated).toBe(true);

    // 非法数据集 / 逃逸路径 / 缺参
    const bad = path.join(tmp, "bad.jsonl");
    await fs.writeFile(bad, "{oops\n", "utf8");
    const rb = await runCapture(["kb", "recall-test", "--workdir", tmp, "--domain", "design", "--dataset", bad, "--json"]);
    expect(rb.code).toBe(2);
    expect(rb.stdout).toBe("");
    const esc = await runCapture(["kb", "recall-test", "--workdir", tmp, "--domain", "design", "--dataset", "/etc/passwd", "--json"]);
    expect(esc.code).toBe(8);
    const miss = await runCapture(["kb", "recall-test", "--workdir", tmp, "--domain", "design", "--json"]);
    expect(miss.code).toBe(2);
  });

  it.skipIf(!hasSpecRepo())("matches knowledge/kb-recall-eval spec (Spec-Code Parity)", async () => {
    const specRoot = process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
    const active = path.join(specRoot, "openspec/changes/add-rag-recall-evaluation/specs/knowledge/kb-recall-eval/spec.md");
    const main = path.join(specRoot, "openspec/specs/knowledge/kb-recall-eval/spec.md");
    const text = await fs.readFile(fsSync.existsSync(main) ? main : active, "utf8");
    for (const kw of ["hitRate", "ndcg10", "ocr_error", "chunking_loss", "embedding_miss", "--with-attribution", "--recall-dataset"]) {
      expect(text).toContain(kw);
    }
  });
});
