import { createHash } from "node:crypto";
import { WireError } from "../../core/exit-codes.js";
import type { ChunkType, EmbeddingStrategy, RagEngineDriver } from "../types.js";
import { KbDomainSchema, validateChunkTypesForDomain } from "../types.js";
import {
  DEFAULT_KEYWORD_WEIGHT,
  DEFAULT_RRF_K,
  DEFAULT_TOP_K,
  type Citation,
  type RetrievalHit,
  type RetrievalStrategy,
} from "./types.js";
import { WeightedRrfRetrievalStrategy } from "./weighted-rrf-strategy.js";

export interface KbQueryInput {
  readonly driver: RagEngineDriver;
  readonly embedding?: EmbeddingStrategy;
  readonly strategy?: RetrievalStrategy;
  readonly query: string;
  readonly domain: string;
  readonly chunkTypes?: readonly string[];
  readonly topK?: number;
  readonly keywordWeight?: number;
}

export interface KbQueryPayload {
  readonly queryId: string;
  readonly domain: string;
  readonly hits: readonly RetrievalHit[];
  readonly citations: readonly Citation[];
  readonly degraded: "bm25" | null;
}

/**
 * F15 KB.Query：单域检索 -> 融合 -> 引用封装
 */
export async function runKbQuery(input: KbQueryInput): Promise<KbQueryPayload> {
  const query = input.query.trim();
  if (query.length === 0) {
    throw new WireError("INVALID_ARGUMENT", "Query must not be empty");
  }
  if (!KbDomainSchema.safeParse(input.domain).success) {
    throw new WireError(
      "INVALID_INPUT",
      `Unknown domain '${input.domain}'. Allowed: ${KbDomainSchema.options.join(", ")}`,
    );
  }
  const topK = input.topK ?? DEFAULT_TOP_K;
  if (!Number.isInteger(topK) || topK < 1 || topK > 100) {
    throw new WireError("INVALID_ARGUMENT", "--top-k must be an integer in 1..100");
  }
  const keywordWeight = input.keywordWeight ?? DEFAULT_KEYWORD_WEIGHT;
  if (!(keywordWeight >= 0 && keywordWeight <= 1)) {
    throw new WireError("INVALID_ARGUMENT", "keyword weight must be within 0..1");
  }
  const chunkTypes: ChunkType[] | undefined =
    input.chunkTypes && input.chunkTypes.length > 0
      ? validateChunkTypesForDomain(input.domain, input.chunkTypes)
      : undefined;

  let queryEmbedding: readonly number[] | undefined;
  if (input.embedding) {
    try {
      const emb = await input.embedding.embedBatch({ texts: [query] });
      if (emb.embeddings && emb.embeddings[0] && emb.degraded === null) {
        queryEmbedding = emb.embeddings[0];
      }
    } catch {
      queryEmbedding = undefined; // 向量路失败 -> 兜底 BM25
    }
  }

  const candidates = await input.driver.searchCandidates({
    domain: input.domain,
    query,
    ...(chunkTypes ? { chunkTypes } : {}),
    limit: Math.max(topK * 4, 20),
    ...(queryEmbedding ? { queryEmbedding } : {}),
  });

  const strategy = input.strategy ?? new WeightedRrfRetrievalStrategy();
  const out = strategy.fuse(candidates, {
    topK,
    keywordWeight,
    rrfK: DEFAULT_RRF_K,
  });

  const queryId = `q-${createHash("sha256")
    .update(`${input.domain}\n${query}\n${topK}\n${(chunkTypes ?? []).join(",")}`)
    .digest("hex")
    .slice(0, 12)}`;

  return {
    queryId,
    domain: input.domain,
    hits: out.hits,
    citations: out.hits.map((h) => h.citation),
    degraded: out.degraded,
  };
}
