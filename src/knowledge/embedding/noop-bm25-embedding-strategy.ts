import type {
  EmbeddingBatchRequest,
  EmbeddingBatchResult,
  EmbeddingStrategy,
} from "../types.js";

/**
 * 无本地嵌入模型时的默认兜底策略：不阻断导出/入库，显式返回 degraded: "bm25"
 */
export class NoopBm25EmbeddingStrategy implements EmbeddingStrategy {
  public readonly id = "noop-bm25-fallback";
  private readonly requestedModelId: string | null;
  private readonly reason: string;

  public constructor(
    requestedModelId?: string,
    reason = "No local loopback embedding endpoint configured",
  ) {
    this.requestedModelId = requestedModelId ?? null;
    this.reason = reason;
  }

  public async embedBatch(_req: EmbeddingBatchRequest): Promise<EmbeddingBatchResult> {
    return {
      embeddings: null,
      modelId: this.requestedModelId,
      dimensions: 0,
      degraded: "bm25",
      degradedReason: this.reason,
    };
  }
}
