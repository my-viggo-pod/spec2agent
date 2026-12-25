import fs from "node:fs/promises";
import path from "node:path";
import type { ChunkRecord } from "../types.js";

/**
 * 通用 JSONL 导出器（兼容 RAGFlow / Dify 直接导入）
 */
export async function exportJsonlBundle(
  outputDir: string,
  chunks: readonly ChunkRecord[],
): Promise<string> {
  await fs.mkdir(outputDir, { recursive: true });
  const target = path.join(outputDir, "chunks.jsonl");

  const lines = chunks.map((c) =>
    JSON.stringify({
      id: c.id,
      text: c.text,
      metadata: {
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
              tags: c.hints.tags,
              weight: c.hints.weight,
              relatedEndpoints: c.hints.relatedEndpoints,
            }
          : {}),
      },
    }),
  );

  await fs.writeFile(
    target,
    lines.length > 0 ? `${lines.join("\n")}\n` : "",
    "utf8",
  );
  return target;
}
