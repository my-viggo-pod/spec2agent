import type { CommandContext } from "../../dispatcher/command-dispatcher.js";
import { AdaptiveChunkingStrategy } from "../../knowledge/chunker/adaptive-chunker.js";
import {
  createRagEngineDriver,
  type RagDriverKind,
} from "../../knowledge/driver/driver-factory.js";
import { LoopbackEmbeddingStrategy } from "../../knowledge/embedding/loopback-embedding-strategy.js";
import { NoopBm25EmbeddingStrategy } from "../../knowledge/embedding/noop-bm25-embedding-strategy.js";
import type { EmbeddingStrategy, RagEngineDriver } from "../../knowledge/types.js";

export interface KnowledgeRuntimeOptions {
  readonly driver: RagDriverKind;
  readonly dbPath?: string;
  readonly embeddingModelId?: string;
  readonly embeddingEndpoint?: string;
}

export interface KnowledgeRuntime {
  readonly driver: RagEngineDriver;
  readonly embedding: EmbeddingStrategy;
  readonly chunker: AdaptiveChunkingStrategy;
}

/**
 * 统一装配 CLI 知识库运行时（RagEngineDriver + EmbeddingStrategy + AdaptiveChunkingStrategy），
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
  const embedding: EmbeddingStrategy =
    options.embeddingEndpoint && options.embeddingModelId
      ? new LoopbackEmbeddingStrategy({
          baseUrl: options.embeddingEndpoint,
          modelId: options.embeddingModelId,
        })
      : new NoopBm25EmbeddingStrategy(options.embeddingModelId);
  const chunker = new AdaptiveChunkingStrategy();

  try {
    return await fn({ driver, embedding, chunker });
  } finally {
    await driver.close?.();
  }
}
