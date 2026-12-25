import type { SearchCandidatesResult } from "../types.js";

export const DEFAULT_KEYWORD_WEIGHT = 0.3; // retrieval.keyword_weight
export const DEFAULT_RRF_K = 60;
export const DEFAULT_TOP_K = 5;

export interface Citation {
  readonly source: string;
  readonly ref: string;
  readonly snapshotUrl?: string;
}

export interface RetrievalHit {
  readonly chunkId: string;
  readonly docId: string;
  readonly chunkType: string;
  readonly text: string;
  readonly score: number;
  readonly citation: Citation;
}

export interface RetrievalOptions {
  readonly topK: number;
  readonly keywordWeight: number;
  readonly rrfK: number;
}

export interface RetrievalOutput {
  readonly hits: readonly RetrievalHit[];
  readonly degraded: "bm25" | null;
}

/**
 * 检索融合策略接口（C08 就地冻结）
 */
export interface RetrievalStrategy {
  readonly id: string;
  fuse(candidates: SearchCandidatesResult, options: RetrievalOptions): RetrievalOutput;
}
