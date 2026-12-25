import type { LlmAdapterFacade } from "../../llm/adapter-facade.js";

export type QueryPlanMode = "fts" | "vector" | "hybrid";

export interface QueryPlanGroup {
  readonly kind: "fts" | "vector";
  readonly terms: readonly string[];
  readonly weight: number;
}

export interface QueryPlan {
  readonly originalQuery: string;
  readonly effectiveQuery: string;
  readonly rewritten: boolean;
  readonly rewriteSkippedReason?: string;
  readonly mode: QueryPlanMode;
  readonly anchors: readonly string[];
  readonly groups: readonly QueryPlanGroup[];
  readonly keywordWeight: number;
  readonly anchorBoost: number;
  readonly fuseStrategy: "weighted_rrf";
}

const MAX_REWRITTEN_QUERY_CHARS = 256;
const QUOTED_ANCHOR_RE = /"([^"\n]{2,120})"/g;
const HTTP_PATH_ANCHOR_RE = /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/[A-Za-z0-9_./{}:-]+|\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_.{}-]+)+/g;
const SYMBOL_ANCHOR_RE = /\b(?:[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*|[a-z]+_[a-z0-9_]+|[a-z]+[A-Z][A-Za-z0-9]*)\b/g;

function extractAnchors(query: string): string[] {
  const seen = new Set<string>();
  const add = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.length >= 2) {
      seen.add(trimmed);
    }
  };
  for (const m of query.matchAll(QUOTED_ANCHOR_RE)) {
    if (m[1]) add(m[1]);
  }
  for (const m of query.matchAll(HTTP_PATH_ANCHOR_RE)) {
    add(m[0]);
  }
  for (const m of query.matchAll(SYMBOL_ANCHOR_RE)) {
    add(m[0]);
  }
  return [...seen];
}

function stripAnchors(query: string, anchors: readonly string[]): string {
  let rest = query;
  for (const anchor of anchors) {
    rest = rest.split(`"${anchor}"`).join(" ").split(anchor).join(" ");
  }
  return rest.replace(/["'`]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * O05 C1 规则式查询规划器（zg #2 蓝本，F15 Beta 增量）：
 * 零 LLM 依赖，按引号/路径/代码符号锚点检测拆分为 fts / vector / hybrid(fuse) 组；
 * 当注入可选 LlmAdapter（B7 接缝）且有凭据时，静默叠加查询改写增强
 */
export class RuleBasedQueryPlanner {
  public plan(query: string): QueryPlan {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      return {
        originalQuery: "",
        effectiveQuery: "",
        rewritten: false,
        mode: "vector",
        anchors: [],
        groups: [],
        keywordWeight: 0.2,
        anchorBoost: 0,
        fuseStrategy: "weighted_rrf",
      };
    }
    const anchors = extractAnchors(trimmed);
    const residual = stripAnchors(trimmed, anchors);
    const residualTokens = residual.match(/[\p{L}\p{N}_]+/gu) ?? [];

    if (anchors.length > 0 && residualTokens.length === 0) {
      return {
        originalQuery: trimmed,
        effectiveQuery: trimmed,
        rewritten: false,
        mode: "fts",
        anchors,
        groups: [{ kind: "fts", terms: anchors, weight: 0.75 }],
        keywordWeight: 0.75,
        anchorBoost: 0.02,
        fuseStrategy: "weighted_rrf",
      };
    }

    if (anchors.length === 0) {
      return {
        originalQuery: trimmed,
        effectiveQuery: trimmed,
        rewritten: false,
        mode: "vector",
        anchors: [],
        groups: [{ kind: "vector", terms: [trimmed], weight: 0.8 }],
        keywordWeight: 0.2,
        anchorBoost: 0,
        fuseStrategy: "weighted_rrf",
      };
    }

    return {
      originalQuery: trimmed,
      effectiveQuery: trimmed,
      rewritten: false,
      mode: "hybrid",
      anchors,
      groups: [
        { kind: "fts", terms: anchors, weight: 0.45 },
        { kind: "vector", terms: [residual], weight: 0.55 },
      ],
      keywordWeight: 0.45,
      anchorBoost: 0.015,
      fuseStrategy: "weighted_rrf",
    };
  }

  public async planWithOptionalRewrite(
    query: string,
    llm?: Pick<LlmAdapterFacade, "completeOptional">,
  ): Promise<QueryPlan> {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      return this.plan("");
    }
    let effective = trimmed;
    let rewritten = false;
    let rewriteSkippedReason: string | undefined;

    if (llm) {
      try {
        const res = await llm.completeOptional({
          prompt: `Rewrite this API documentation search query concisely while preserving exact paths or symbols:\n${trimmed}`,
          maxTokens: 64,
        });
        if (res.skipped) {
          rewriteSkippedReason = res.reason;
        } else {
          const singleLine = res.result.text
            .replace(/[\r\n]+/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, MAX_REWRITTEN_QUERY_CHARS);
          if (singleLine.length > 0) {
            effective = singleLine;
            rewritten = effective !== trimmed;
          } else {
            rewriteSkippedReason = "empty_rewrite";
          }
        }
      } catch (err) {
        // 查询改写失败时静默回退原始 query 并记录跳过原因，不阻塞检索
        rewriteSkippedReason = err instanceof Error ? err.message : String(err);
      }
    }

    const base = this.plan(effective);
    return {
      ...base,
      originalQuery: trimmed,
      effectiveQuery: effective,
      rewritten,
      ...(rewriteSkippedReason ? { rewriteSkippedReason } : {}),
    };
  }
}
