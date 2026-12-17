export type AttributionCategory = "ocr_error" | "chunking_loss" | "embedding_miss" | "unknown";

export interface QaExpected {
  readonly chunkIds: readonly string[];
  readonly sources: readonly string[];
  readonly evidence: readonly string[];
}

export interface QaRecord {
  readonly question: string;
  readonly expected: QaExpected;
}

export interface RecallMetrics {
  readonly hitRate: number;
  readonly precision: number;
  readonly recall: number;
  readonly mrr: number;
  readonly ndcg3: number;
  readonly ndcg10: number;
  readonly map: number;
}

export interface MissedItem {
  readonly question: string;
  readonly attribution?: {
    readonly category: AttributionCategory;
    readonly reason: string;
    readonly tierRejections?: readonly { readonly tier: string; readonly reason: string }[];
  };
}

export interface RecallReport {
  readonly domain: string;
  readonly totalQueries: number;
  readonly topK: number;
  readonly metrics: RecallMetrics;
  readonly missed: readonly MissedItem[];
  readonly attribution?: { readonly counts: Record<AttributionCategory, number> };
  readonly degraded: "bm25" | null;
}
