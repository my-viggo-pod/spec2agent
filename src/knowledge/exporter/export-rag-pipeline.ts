import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { WireError } from "../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import {
  AdaptiveChunkingStrategy,
  DEFAULT_PREVIEW_LIMITS,
} from "../chunker/adaptive-chunker.js";
import { LoopbackEmbeddingStrategy } from "../embedding/loopback-embedding-strategy.js";
import { NoopBm25EmbeddingStrategy } from "../embedding/noop-bm25-embedding-strategy.js";
import type {
  ChunkingConfig,
  ChunkingStrategy,
  ChunkRecord,
  EmbeddingStrategy,
  SplitDiagnostics,
} from "../types.js";
import { exportChromaBundle } from "./chroma-exporter.js";
import { exportJsonlBundle } from "./jsonl-exporter.js";

export type RagExportEmit = "chroma" | "jsonl" | "both";

export interface ExportRagRequest {
  readonly inputPath: string;
  readonly workdir: string;
  readonly emit: RagExportEmit;
  readonly outputDir: string;
  readonly domain?: string;
  readonly embeddingModelId?: string;
  readonly embeddingEndpoint?: string;
  readonly previewChunks?: boolean;
  readonly parentChild?: boolean;
  readonly withRetrievalHints?: boolean;
  readonly materializeChroma?: boolean;
  readonly strategy?: ChunkingConfig["strategy"];
  readonly chunker?: ChunkingStrategy;
  readonly embeddingStrategy?: EmbeddingStrategy;
}

export interface ExportRagResult {
  readonly inputPath: string;
  readonly outputDir: string;
  readonly emit: RagExportEmit;
  readonly chunkCount: number;
  readonly embeddingModelId: string | null;
  readonly degraded: "bm25" | null;
  readonly degradedReason?: string;
  readonly diagnostics: SplitDiagnostics;
  readonly chunks: readonly ChunkRecord[];
  readonly writtenFiles: readonly string[];
}

export async function loadStructuredOrTextInput(inputPath: string): Promise<unknown> {
  const raw = await fs.readFile(inputPath, "utf8");
  const ext = path.extname(inputPath).toLowerCase();
  if (ext === ".json") {
    try {
      return JSON.parse(raw);
    } catch (err) {
      throw new WireError(
        "PARSE_FAILED",
        `Invalid JSON in '${path.basename(inputPath)}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (ext === ".yaml" || ext === ".yml") {
    try {
      return YAML.parse(raw);
    } catch (err) {
      throw new WireError(
        "PARSE_FAILED",
        `Invalid YAML in '${path.basename(inputPath)}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return raw;
}

/**
 * export-rag 主管线：切分 -> 本地合规嵌入(或无阻塞 BM25 降级) -> 导出 ChromaDB / JSONL
 */
export async function runExportRagPipeline(
  req: ExportRagRequest,
): Promise<ExportRagResult> {
  const safeInput = assertWithinWorkdir(req.workdir, req.inputPath);
  const safeOutDir = assertWithinWorkdir(req.workdir, req.outputDir);

  const payload = await loadStructuredOrTextInput(safeInput);
  const chunker = req.chunker ?? new AdaptiveChunkingStrategy();

  const { chunks, diagnostics } = chunker.splitWithDiagnostics(payload, safeInput, {
    ...(req.domain !== undefined ? { domain: req.domain } : {}),
    ...(req.strategy !== undefined ? { strategy: req.strategy } : {}),
    parentChild: req.parentChild ?? false,
    withRetrievalHints: req.withRetrievalHints ?? false,
    ...(req.previewChunks
      ? {
          previewCapChars: DEFAULT_PREVIEW_LIMITS.maxChars,
          previewCapChunks: DEFAULT_PREVIEW_LIMITS.maxChunks,
        }
      : {}),
  });

  const embeddingStrategy =
    req.embeddingStrategy ??
    (req.embeddingEndpoint && req.embeddingModelId
      ? new LoopbackEmbeddingStrategy({
          baseUrl: req.embeddingEndpoint,
          modelId: req.embeddingModelId,
        })
      : new NoopBm25EmbeddingStrategy(req.embeddingModelId));

  const embeddingResult = await embeddingStrategy.embedBatch({
    texts: chunks.map((c) => c.text),
    ...(req.embeddingModelId ? { modelId: req.embeddingModelId } : {}),
  });

  const writtenFiles: string[] = [];
  if (req.previewChunks) {
    // 预览模式下仅写入截断预览报告或不写全量文件；这里将 preview-chunks.json 写入输出目录便于消费
    await fs.mkdir(safeOutDir, { recursive: true });
    const previewFile = path.join(safeOutDir, "preview-chunks.json");
    await fs.writeFile(
      previewFile,
      `${JSON.stringify({ diagnostics, chunks }, null, 2)}\n`,
      "utf8",
    );
    writtenFiles.push(previewFile);
  } else {
    if (req.emit === "chroma" || req.emit === "both") {
      const chromaRes = await exportChromaBundle({
        outputDir: safeOutDir,
        workdir: req.workdir,
        chunks,
        embeddingResult,
        materialize: req.materializeChroma,
      });
      writtenFiles.push(chromaRes.chromaJsonPath, chromaRes.manifestPath);
      if (chromaRes.materializedPath) {
        writtenFiles.push(chromaRes.materializedPath);
      }
    }
    if (req.emit === "jsonl" || req.emit === "both") {
      const jsonlFile = await exportJsonlBundle(safeOutDir, chunks);
      writtenFiles.push(jsonlFile);
    }
  }

  return {
    inputPath: safeInput,
    outputDir: safeOutDir,
    emit: req.emit,
    chunkCount: chunks.length,
    embeddingModelId: embeddingResult.modelId,
    degraded: embeddingResult.degraded,
    ...(embeddingResult.degradedReason !== undefined
      ? { degradedReason: embeddingResult.degradedReason }
      : {}),
    diagnostics,
    chunks,
    writtenFiles,
  };
}
