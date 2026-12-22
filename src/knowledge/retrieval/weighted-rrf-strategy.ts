import type { SearchCandidate, SearchCandidatesResult } from "../types.js";
import type {
  RetrievalHit,
  RetrievalOptions,
  RetrievalOutput,
  RetrievalStrategy,
} from "./types.js";

export function toHit(c: SearchCandidate, score: number): RetrievalHit {
  return {
    chunkId: c.chunkId,
    docId: c.docId,
    chunkType: c.chunkType,
    text: c.text,
    score,
    citation: {
      source: c.sourcePath,
      ref: c.pageOrLineRef ?? c.chunkId,
      ...(c.snapshotUrl ? { snapshotUrl: c.snapshotUrl } : {}),
    },
  };
}

/**
 * 加权 RRF：score = w_v/(k+rank_v) + w_k/(k+rank_k)（rank 从 1 起）
 */
export class WeightedRrfRetrievalStrategy implements RetrievalStrategy {
  public readonly id = "weighted-rrf";

  public fuse(cands: SearchCandidatesResult, opts: RetrievalOptions): RetrievalOutput {
    if (cands.fused) {
      const hits = cands.fused.slice(0, opts.topK).map((c) => toHit(c, c.rawScore));
      return { hits, degraded: cands.vectorAvailable ? null : "bm25" };
    }

    const vectorUsable = cands.vectorAvailable && cands.vector.length > 0;
    const wk = vectorUsable ? opts.keywordWeight : 1;
    const wv = vectorUsable ? 1 - opts.keywordWeight : 0;
    const scores = new Map<string, { cand: SearchCandidate; score: number }>();

    const accumulate = (list: readonly SearchCandidate[], weight: number): void => {
      list.forEach((cand, idx) => {
        const add = weight / (opts.rrfK + idx + 1);
        const cur = scores.get(cand.chunkId);
        if (cur) cur.score += add;
        else scores.set(cand.chunkId, { cand, score: add });
      });
    };
    accumulate(cands.keyword, wk);
    if (vectorUsable) accumulate(cands.vector, wv);

    const hits = [...scores.values()]
      .sort((a, b) => b.score - a.score || a.cand.chunkId.localeCompare(b.cand.chunkId))
      .slice(0, opts.topK)
      .map((e) => toHit(e.cand, e.score));
    return { hits, degraded: vectorUsable ? null : "bm25" };
  }
}
