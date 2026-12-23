import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  parseDriverKind,
  parseEnumFlag,
  parseFlags,
} from "../../src/cli/commands/arg-utils.js";
import { createDefaultDispatcher } from "../../src/cli/main.js";
import { resolvePackageRoot } from "../../src/core/package-root.js";
import { AdaptiveChunkingStrategy } from "../../src/knowledge/chunker/adaptive-chunker.js";
import { exportChromaBundle } from "../../src/knowledge/exporter/chroma-exporter.js";
import { runExportRagPipeline } from "../../src/knowledge/exporter/export-rag-pipeline.js";
import { WeightedRrfRetrievalStrategy } from "../../src/knowledge/retrieval/weighted-rrf-strategy.js";
import type { SearchCandidate } from "../../src/knowledge/types.js";
import type {
  SubprocessOptions,
  SubprocessResult,
  SubprocessRunner,
} from "../../src/runtime/subprocess-runner.js";
import { DefaultMockGenStrategy, runSmokeLoop } from "../../src/verification/index.js";

function cand(id: string, rawScore: number): SearchCandidate {
  return {
    chunkId: id,
    docId: `doc-${id}`,
    domain: "api",
    chunkType: "endpoint",
    text: `content for ${id}`,
    sourcePath: `src/${id}.ts`,
    rawScore,
  };
}

describe("F-35 P2 Secondary Edge Cases & Shared Utilities", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-f35-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("computes exact WeightedRrfRetrievalStrategy scores, tie-breaking, fused passthrough, and BM25 fallback", () => {
    const rrf = new WeightedRrfRetrievalStrategy();

    // 1. 双路融合精确算式：score = w_v/(k+rank_v) + w_k/(k+rank_k)
    const hybrid = rrf.fuse(
      {
        keyword: [cand("c-a", 10), cand("c-b", 5)],
        vector: [cand("c-b", 0.9), cand("c-a", 0.8)],
        vectorAvailable: true,
      },
      { topK: 5, rrfK: 60, keywordWeight: 0.3 },
    );
    expect(hybrid.degraded).toBeNull();
    // c-b: 0.7/(60+1) + 0.3/(60+2) = 0.0114754... + 0.0048387... = 0.0163141...
    // c-a: 0.7/(60+2) + 0.3/(60+1) = 0.0112903... + 0.0049180... = 0.0162083...
    expect(hybrid.hits[0]?.chunkId).toBe("c-b");
    expect(hybrid.hits[0]?.score).toBeCloseTo(0.7 / 61 + 0.3 / 62, 10);
    expect(hybrid.hits[1]?.chunkId).toBe("c-a");
    expect(hybrid.hits[1]?.score).toBeCloseTo(0.7 / 62 + 0.3 / 61, 10);

    // 2. 纯 BM25 降级（vectorAvailable=false -> w_k=1, degraded="bm25"）
    const bm25Only = rrf.fuse(
      {
        keyword: [cand("k-1", 4), cand("k-2", 2)],
        vector: [],
        vectorAvailable: false,
      },
      { topK: 1, rrfK: 60, keywordWeight: 0.3 },
    );
    expect(bm25Only.degraded).toBe("bm25");
    expect(bm25Only.hits).toHaveLength(1);
    expect(bm25Only.hits[0]?.score).toBeCloseTo(1 / 61, 10);

    // 3. 预融合通道直通（cands.fused）
    const passthrough = rrf.fuse(
      {
        keyword: [],
        vector: [],
        fused: [cand("f-1", 0.88), cand("f-2", 0.44)],
        vectorAvailable: true,
      },
      { topK: 1, rrfK: 60, keywordWeight: 0.3 },
    );
    expect(passthrough.degraded).toBeNull();
    expect(passthrough.hits.map((h) => [h.chunkId, h.score])).toEqual([["f-1", 0.88]]);
  });

  it("supports AdaptiveChunkingStrategy function tier and TierRejection fallback", () => {
    const chunker = new AdaptiveChunkingStrategy();
    const tsSource = [
      "/** Create an invoice */",
      "export async function createInvoice(amount: number) {",
      "  return { amount };",
      "}",
      "",
      "export class InvoiceStore {",
      "  list() { return []; }",
      "}",
    ].join("\n");

    const fnOut = chunker.splitWithDiagnostics(tsSource, "invoice.ts", { strategy: "function" });
    expect(fnOut.diagnostics.selectedTier).toBe("function");
    expect(fnOut.chunks.length).toBeGreaterThanOrEqual(2);
    expect(fnOut.chunks.every((c) => c.chunkType === "func")).toBe(true);

    // 无标题、无函数纯文本 -> 触发 function TierRejection 并回退 recursive
    const plainOut = chunker.splitWithDiagnostics(
      "Plain operational notes without headings or functions.",
      "notes.txt",
      { strategy: "function" },
    );
    expect(plainOut.diagnostics.selectedTier).toBe("recursive");
    expect(plainOut.diagnostics.rejected.some((r) => r.tier === "function")).toBe(true);
  });

  it("handles export-rag --preview-chunks truncation and --materialize-chroma paths", async () => {
    const inputPath = path.join(tmpDir, "guide.md");
    const bigSections = Array.from(
      { length: 20 },
      (_, i) => `## Section ${i + 1}\n\n${"Lorem ipsum dolor sit amet. ".repeat(180)}`,
    ).join("\n\n");
    await fs.writeFile(inputPath, bigSections, "utf8");

    const previewDir = path.join(tmpDir, "preview-out");
    const dispatcher = createDefaultDispatcher();
    const previewOutcome = await dispatcher.dispatch([
      "--workdir",
      tmpDir,
      "export-rag",
      "-i",
      inputPath,
      "-o",
      previewDir,
      "--preview-chunks",
      "--json",
    ]);
    expect(previewOutcome.exitCode).toBe(0);
    const previewFile = path.join(previewDir, "preview-chunks.json");
    const previewJson = JSON.parse(await fs.readFile(previewFile, "utf8")) as {
      diagnostics: { truncated: boolean; totalChars: number };
      chunks: unknown[];
    };
    expect(previewJson.diagnostics.truncated).toBe(true);
    expect(previewJson.diagnostics.totalChars).toBeLessThanOrEqual(64_000);

    // --materialize-chroma 成功与失败路径（通过注入 stub runner 验证两支行为）
    const smallPath = path.join(tmpDir, "small.md");
    await fs.writeFile(smallPath, "# Small\nHello RAG", "utf8");
    const res = await runExportRagPipeline({
      inputPath: smallPath,
      workdir: tmpDir,
      emit: "jsonl",
      outputDir: path.join(tmpDir, "jsonl-only"),
    });

    const okRunner = {
      async run(_opts: SubprocessOptions): Promise<SubprocessResult> {
        return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 5 };
      },
    } as unknown as SubprocessRunner;

    const chromaOk = await exportChromaBundle({
      outputDir: path.join(tmpDir, "chroma-ok"),
      workdir: tmpDir,
      chunks: res.chunks,
      embeddingResult: { embeddings: null, modelId: null, dimensions: 0, degraded: "bm25" },
      materialize: true,
      runner: okRunner,
    });
    expect(chromaOk.materializedPath).toBe(path.join(tmpDir, "chroma-ok", "chroma-db"));

    const failRunner = {
      async run(_opts: SubprocessOptions): Promise<SubprocessResult> {
        return {
          exitCode: 1,
          signal: null,
          stdout: "",
          stderr: "ModuleNotFoundError: No module named 'chromadb'",
          durationMs: 3,
        };
      },
    } as unknown as SubprocessRunner;

    await expect(
      exportChromaBundle({
        outputDir: path.join(tmpDir, "chroma-fail"),
        workdir: tmpDir,
        chunks: res.chunks,
        embeddingResult: { embeddings: null, modelId: null, dimensions: 0, degraded: "bm25" },
        materialize: true,
        runner: failRunner,
      }),
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
  });

  it("recovers cleanly in SmokeRunner when a flaky first attempt fails and retry succeeds", async () => {
    const spec = {
      openapi: "3.0.3" as const,
      info: { title: "Flaky API", version: "1.0.0" },
      paths: {
        "/health": {
          get: {
            operationId: "getHealth",
            responses: { "200": { description: "ok" } },
          },
        },
      },
      provenance: {
        artifactId: "flaky-spec",
        sourcePath: path.join(tmpDir, "spec.json"),
        contentHash: `sha256:${"a".repeat(64)}`,
        producer: "test",
        producedAt: new Date().toISOString(),
        pageOrLineRef: "L1",
      },
    };
    const bundle = await new DefaultMockGenStrategy().generate(spec);
    let calls = 0;
    const flakyRunner = {
      async run(_opts: SubprocessOptions): Promise<SubprocessResult> {
        calls += 1;
        if (calls === 1) {
          return {
            exitCode: 1,
            signal: null,
            stdout: "FAILED test_health.py::test_get_health_200\n1 failed in 0.05s",
            stderr: "",
            durationMs: 12,
          };
        }
        return {
          exitCode: 0,
          signal: null,
          stdout: "1 passed in 0.04s",
          stderr: "",
          durationMs: 10,
        };
      },
    } as unknown as SubprocessRunner;

    const report = await runSmokeLoop({
      bundle,
      suiteDir: tmpDir,
      workdir: tmpDir,
      target: "mock",
      baseUrl: "http://127.0.0.1:49999",
      gateMode: "smoke",
      maxRetries: 2,
      runner: flakyRunner,
    });

    expect(report.passed).toBe(true);
    expect(report.blocked).toBe(false);
    expect(report.attempts).toHaveLength(2);
    expect(report.attempts[0]?.passed).toBe(false);
    expect(report.attempts[0]?.failures).toContain("test_health.py::test_get_health_200");
    expect(report.attempts[1]?.passed).toBe(true);
  });

  it("resolves package root accurately and parses short/attached CLI aliases", async () => {
    const root = resolvePackageRoot();
    const pkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8")) as {
      name: string;
    };
    expect(pkg.name).toBe("@viggo-pod/spec2agent");

    const parsed = parseFlags(
      ["-ispec.json", "-o", "./out", "--enhance"],
      {
        value: ["--input", "--output"],
        bool: ["--enhance"],
        aliases: { "-i": "--input", "-o": "--output" },
      },
      "parse",
    );
    expect(parsed.values.get("--input")).toBe("spec.json");
    expect(parsed.values.get("--output")).toBe("./out");
    expect(parsed.bools.has("--enhance")).toBe(true);

    expect(parseEnumFlag("md", "--emit", ["openapi", "md", "all"] as const, "all")).toBe("md");
    expect(() => parseEnumFlag("xml", "--emit", ["openapi", "md", "all"] as const, "all")).toThrow();
    expect(parseDriverKind(undefined)).toBe("auto");
    expect(() => parseDriverKind("bogus")).toThrow();
  });
});
