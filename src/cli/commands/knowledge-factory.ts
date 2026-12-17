import type { CommandContext } from "../../dispatcher/command-dispatcher.js";
import {
  createRagEngineDriver,
  type RagDriverKind,
} from "../../knowledge/driver/driver-factory.js";
import {
  resolveChunkingStrategy,
  resolveEmbeddingStrategy,
  type ChunkerKind,
  type EmbeddingEngineKind,
} from "../../knowledge/strategy-factory.js";
import type { ChunkingStrategy, EmbeddingStrategy, RagEngineDriver } from "../../knowledge/types.js";

export {
  resolveChunkingStrategy,
  resolveEmbeddingStrategy,
  type ChunkerKind,
  type EmbeddingEngineKind,
};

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
