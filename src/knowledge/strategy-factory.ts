import { WireError } from "../core/exit-codes.js";
import { AdaptiveChunkingStrategy } from "./chunker/adaptive-chunker.js";
import { ModuleAggregatedChunkingStrategy } from "./chunker/module-aggregated-chunker.js";
import { LocalOnnxEmbeddingStrategy } from "./embedding/local-onnx-embedding-strategy.js";
import { LoopbackEmbeddingStrategy } from "./embedding/loopback-embedding-strategy.js";
import { NoopBm25EmbeddingStrategy } from "./embedding/noop-bm25-embedding-strategy.js";
import type { ChunkingStrategy, EmbeddingStrategy } from "./types.js";

export type ChunkerKind = "adaptive" | "module";
export type EmbeddingEngineKind = "auto" | "noop" | "loopback" | "local-onnx";

export const VALID_CHUNKER_KINDS: readonly ChunkerKind[] = ["adaptive", "module"];
export const VALID_EMBEDDING_ENGINES: readonly EmbeddingEngineKind[] = [
  "auto",
  "noop",
  "loopback",
  "local-onnx",
];

/**
 * 知识库领域统一的嵌入策略工厂（供 export-rag / ingest / kb query / kb recall-test 复用）
 */
export function resolveEmbeddingStrategy(options: {
  readonly embeddingEngine?: EmbeddingEngineKind;
  readonly embeddingModelId?: string;
  readonly embeddingEndpoint?: string;
}): EmbeddingStrategy {
  const engine = options.embeddingEngine ?? "auto";
  if (engine === "local-onnx") {
    return new LocalOnnxEmbeddingStrategy({
      ...(options.embeddingModelId ? { modelId: options.embeddingModelId } : {}),
    });
  }
  if (engine === "noop") {
    return new NoopBm25EmbeddingStrategy(options.embeddingModelId);
  }
  if (engine === "loopback") {
    if (!options.embeddingEndpoint || !options.embeddingModelId) {
      throw new WireError(
        "INVALID_ARGUMENT",
        "--embedding-engine loopback requires both --embedding-url (or SPEC2AGENT_EMBEDDING_URL) and --embedding <modelId>",
      );
    }
    return new LoopbackEmbeddingStrategy({
      baseUrl: options.embeddingEndpoint,
      modelId: options.embeddingModelId,
    });
  }
  if (engine === "auto" && options.embeddingEndpoint && options.embeddingModelId) {
    return new LoopbackEmbeddingStrategy({
      baseUrl: options.embeddingEndpoint,
      modelId: options.embeddingModelId,
    });
  }
  return new NoopBm25EmbeddingStrategy(options.embeddingModelId);
}

/**
 * 知识库领域统一的切分策略工厂
 */
export function resolveChunkingStrategy(kind: ChunkerKind = "adaptive"): ChunkingStrategy {
  return kind === "module"
    ? new ModuleAggregatedChunkingStrategy()
    : new AdaptiveChunkingStrategy();
}
