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
    const effectiveKeywordWeight = this.plan.keywordWeight;
    const base = this.rrf.fuse(candidates, {
      topK: Math.max(options.topK * 2, options.topK),
      keywordWeight: effectiveKeywordWeight,
      rrfK: options.rrfK,
    });

    if (this.plan.anchors.length === 0 || this.plan.anchorBoost <= 0) {
      return {
        hits: base.hits.slice(0, options.topK),
        degraded: base.degraded,
      };
    }

    const loweredAnchors = this.plan.anchors.map((a) => a.toLowerCase());
    const rescored = base.hits
      .map((hit) => {
        const lowerText = hit.text.toLowerCase();
        let matched = 0;
        for (const anchor of loweredAnchors) {
          if (lowerText.includes(anchor)) {
            matched += 1;
          }
        }
        return {
          ...hit,
          score: hit.score + matched * this.plan.anchorBoost,
        };
      })
      .sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId))
      .slice(0, options.topK);

    return {
      hits: rescored,
      degraded: base.degraded,
    };
  }
}
