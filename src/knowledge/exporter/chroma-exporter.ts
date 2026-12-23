import fs from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../core/exit-codes.js";
import { resolvePythonBin } from "../../runtime/platform.js";
import { SubprocessRunner } from "../../runtime/subprocess-runner.js";
import type { ChunkRecord, EmbeddingBatchResult } from "../types.js";

export interface ChromaExportBundle {
  readonly ids: readonly string[];
  readonly embeddings: readonly (readonly number[])[] | null;
  readonly metadatas: ReadonlyArray<Record<string, unknown>>;
  readonly documents: readonly string[];
}

export interface ChromaExportResult {
  readonly chromaJsonPath: string;
  readonly manifestPath: string;
  readonly materializedPath?: string;
}

/**
 * 将 Chunk 与可选向量写入标准 ChromaDB 交换包（{ ids, embeddings, metadatas, documents }），
 * 零 Python 强制依赖；仅当 materialize=true 且本机装有 chromadb 时物化持久化集合
 */
export async function exportChromaBundle(params: {
  readonly outputDir: string;
  readonly workdir: string;
  readonly chunks: readonly ChunkRecord[];
  readonly embeddingResult: EmbeddingBatchResult;
  readonly collectionName?: string;
  readonly materialize?: boolean;
  readonly runner?: SubprocessRunner;
}): Promise<ChromaExportResult> {
  await fs.mkdir(params.outputDir, { recursive: true });

  const ids = params.chunks.map((c) => c.id);
  const documents = params.chunks.map((c) => c.text);
  const metadatas = params.chunks.map((c) => ({
    source: "spec2agent",
    sourcePath: c.sourcePath,
    chunkType: c.chunkType,
    contentHash: c.contentHash,
    tokenCount: c.tokenCount,
    ...(c.endpoint ? { endpoint: c.endpoint } : {}),
    ...(c.operationId ? { operationId: c.operationId } : {}),
    ...(c.schemaName ? { schemaName: c.schemaName } : {}),
    ...(c.parentChunkId ? { parentChunkId: c.parentChunkId } : {}),
    ...(c.pageOrLineRef ? { pageOrLineRef: c.pageOrLineRef } : {}),
    ...(c.hints
      ? {
          tags: [...c.hints.tags],
          weight: c.hints.weight,
          relatedEndpoints: [...c.hints.relatedEndpoints],
        }
      : {}),
  }));

  const bundle: ChromaExportBundle = {
    ids,
    embeddings: params.embeddingResult.embeddings,
    metadatas,
    documents,
  };

  const chromaJsonPath = path.join(params.outputDir, "chroma.json");
  await fs.writeFile(chromaJsonPath, `${JSON.stringify(bundle, null, 2)}\n`, "utf8");

  const manifestPath = path.join(params.outputDir, "manifest.json");
  const manifest = {
    schemaVersion: "1.0",
    collectionName: params.collectionName ?? "spec2agent_kb",
    chunkCount: params.chunks.length,
    embeddingModelId: params.embeddingResult.modelId,
    dimensions: params.embeddingResult.dimensions,
    degraded: params.embeddingResult.degraded,
    generatedAt: new Date().toISOString(),
  };
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  let materializedPath: string | undefined;
  if (params.materialize) {
    const runner = params.runner ?? new SubprocessRunner();
    const sqliteOutDir = path.join(params.outputDir, "chroma-db");
    const pyScript = [
      "import json, sys, chromadb",
      "bundle = json.load(open(sys.argv[1], 'r', encoding='utf-8'))",
      "client = chromadb.PersistentClient(path=sys.argv[2])",
      "col = client.get_or_create_collection(name=sys.argv[3])",
      "kwargs = {'ids': bundle['ids'], 'documents': bundle['documents'], 'metadatas': [{k: (json.dumps(v) if isinstance(v, list) else v) for k, v in m.items()} for m in bundle['metadatas']]}",
      "if bundle.get('embeddings'): kwargs['embeddings'] = bundle['embeddings']",
      "if bundle['ids']: col.upsert(**kwargs)",
    ].join("\n");

    const py = resolvePythonBin("SPEC2AGENT_PYTHON_BIN");
    const res = await runner.run({
      command: py.command,
      args: [...py.args, "-c", pyScript, chromaJsonPath, sqliteOutDir, manifest.collectionName],
      workdir: params.workdir,
      timeoutMs: 30_000,
    });
    if (res.exitCode !== 0) {
      throw new WireError(
        "PARSE_FAILED",
        `Failed to materialize ChromaDB collection via local Python (${py.command}): ${res.stderr.trim() || "chromadb unavailable"}`,
        {
          hint: "Omit --materialize-chroma to use standard chroma.json bundle without Python chromadb",
        },
      );
    }
    materializedPath = sqliteOutDir;
  }

  return {
    chromaJsonPath,
    manifestPath,
    ...(materializedPath !== undefined ? { materializedPath } : {}),
  };
}
