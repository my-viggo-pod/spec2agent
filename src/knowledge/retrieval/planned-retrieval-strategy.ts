import type { SearchCandidatesResult } from "../types.js";
import { RuleBasedQueryPlanner, type QueryPlan } from "./query-planner.js";
import type { RetrievalOptions, RetrievalOutput, RetrievalStrategy } from "./types.js";
import { WeightedRrfRetrievalStrategy } from "./weighted-rrf-strategy.js";

/**
 * O05 C1 规则规划融合检索策略（基于 RuleBasedQueryPlanner + WeightedRrfRetrievalStrategy）：
 * 依据 QueryPlan 动态调节 keyword/vector 权重，并对精确命中锚点的分块叠加确定性 anchorBoost
 */
export class PlannedRetrievalStrategy implements RetrievalStrategy {
  public readonly id = "planned-rrf";
  private readonly rrf = new WeightedRrfRetrievalStrategy();
  private readonly plan: QueryPlan;

  public constructor(queryOrPlan: string | QueryPlan, planner = new RuleBasedQueryPlanner()) {
    this.plan = typeof queryOrPlan === "string" ? planner.plan(queryOrPlan) : queryOrPlan;
  }

  public getPlan(): QueryPlan {
    return this.plan;
  }

  public fuse(candidates: SearchCandidatesResult, options: RetrievalOptions): RetrievalOutput {
    const safeTopK =
      Number.isFinite(options.topK) && options.topK > 0 ? Math.floor(options.topK) : 0;
    if (safeTopK === 0) {
      return { hits: [], degraded: null };
    }

    const effectiveKeywordWeight = this.plan.keywordWeight;
    const base = this.rrf.fuse(candidates, {
      topK: Math.max(safeTopK * 2, safeTopK),
      keywordWeight: effectiveKeywordWeight,
      rrfK: options.rrfK,
    });

    if (this.plan.anchors.length === 0 || this.plan.anchorBoost <= 0) {
      return {
        hits: base.hits.slice(0, safeTopK),
        degraded: base.degraded,
      };
    }

    // 去重子串重叠锚点（例如同时抽取 "GET /v1/orders" 与 "/v1/orders"），避免重复叠加加权
    const sortedLowered = [...new Set(this.plan.anchors.map((a) => a.toLowerCase()))].sort(
      (a, b) => b.length - a.length,
    );
    const dedupAnchors: string[] = [];
    for (const anchor of sortedLowered) {
      if (!dedupAnchors.some((longer) => longer.includes(anchor))) {
        dedupAnchors.push(anchor);
      }
    }

    // 量纲自适应：RRF 分值在 ~0.016 区间直接加 anchorBoost，BM25/预融合高分值区间按比例折算
    const maxBaseScore = base.hits.reduce((m, h) => Math.max(m, h.score), 0);
    const boostUnit = maxBaseScore > 1 ? maxBaseScore * this.plan.anchorBoost : this.plan.anchorBoost;
    const maxTotalBoost = boostUnit * 3;

    const rescored = base.hits
      .map((hit) => {
        const lowerText = hit.text.toLowerCase();
        let matched = 0;
        for (const anchor of dedupAnchors) {
          if (lowerText.includes(anchor)) {
            matched += 1;
          }
        }
        return {
          ...hit,
          score: hit.score + Math.min(maxTotalBoost, matched * boostUnit),
        };
      })
      .sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId))
      .slice(0, safeTopK);

    return {
      hits: rescored,
      degraded: base.degraded,
    };
  }
}
