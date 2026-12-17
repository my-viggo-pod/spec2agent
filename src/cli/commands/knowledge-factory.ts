import type { CommandContext } from "../../dispatcher/command-dispatcher.js";
import { AdaptiveChunkingStrategy } from "../../knowledge/chunker/adaptive-chunker.js";
import { ModuleAggregatedChunkingStrategy } from "../../knowledge/chunker/module-aggregated-chunker.js";
import {
  createRagEngineDriver,
  type RagDriverKind,
} from "../../knowledge/driver/driver-factory.js";
import { LocalOnnxEmbeddingStrategy } from "../../knowledge/embedding/local-onnx-embedding-strategy.js";
import { LoopbackEmbeddingStrategy } from "../../knowledge/embedding/loopback-embedding-strategy.js";
import { NoopBm25EmbeddingStrategy } from "../../knowledge/embedding/noop-bm25-embedding-strategy.js";
import type { ChunkingStrategy, EmbeddingStrategy, RagEngineDriver } from "../../knowledge/types.js";

export type ChunkerKind = "adaptive" | "module";
export type EmbeddingEngineKind = "auto" | "noop" | "loopback" | "local-onnx";

export interface KnowledgeRuntimeOptions {
  readonly driver: RagDriverKind;
  readonly dbPath?: string;
  readonly embeddingModelId?: string;
  readonly embeddingEndpoint?: string;
  readonly embeddingEngine?: EmbeddingEngineKind;
  readonly chunker?: ChunkerKind;
}

export interface KnowledgeRuntime {
  readonly driver: RagEngineDriver;
  readonly embedding: EmbeddingStrategy;
  readonly chunker: ChunkingStrategy;
}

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
  if (
    (engine === "loopback" || engine === "auto") &&
    options.embeddingEndpoint &&
    options.embeddingModelId
  ) {
    return new LoopbackEmbeddingStrategy({
      baseUrl: options.embeddingEndpoint,
      modelId: options.embeddingModelId,
    });
  }
  return new NoopBm25EmbeddingStrategy(options.embeddingModelId);
}

export function resolveChunkingStrategy(kind: ChunkerKind = "adaptive"): ChunkingStrategy {
  return kind === "module"
    ? new ModuleAggregatedChunkingStrategy()
    : new AdaptiveChunkingStrategy();
}

/**
 * 统一装配 CLI 知识库运行时（RagEngineDriver + EmbeddingStrategy + ChunkingStrategy），
 * 并托管 driver.close() 清理生命周期
 */
export async function withKnowledgeRuntime<T>(
  ctx: CommandContext,
  options: KnowledgeRuntimeOptions,
  fn: (runtime: KnowledgeRuntime) => Promise<T>,
): Promise<T> {
  const workdir = ctx.workdir ?? process.cwd();
  const safeDbPath =
    options.dbPath !== undefined ? ctx.assertPathWithinWorkdir(options.dbPath) : undefined;
  const driver = createRagEngineDriver({
    driver: options.driver,
    workdir,
    ...(safeDbPath !== undefined ? { dbPath: safeDbPath } : {}),
  });
  const embedding = resolveEmbeddingStrategy({
    ...(options.embeddingEngine ? { embeddingEngine: options.embeddingEngine } : {}),
    ...(options.embeddingModelId ? { embeddingModelId: options.embeddingModelId } : {}),
    ...(options.embeddingEndpoint ? { embeddingEndpoint: options.embeddingEndpoint } : {}),
  });
  const chunker = resolveChunkingStrategy(options.chunker);

  try {
    return await fn({ driver, embedding, chunker });
  } finally {
    await driver.close?.();
  }
}
