import type { QaExpected, RecallMetrics } from "./types.js";

export interface JudgedChunk {
  readonly chunkId: string;
  readonly text: string;
  readonly sourcePath: string;
}

/** 期望单元：chunkIds ∪ evidence ∪（无前两者时的 sources） */
export function buildUnits(e: QaExpected): string[] {
  const units: string[] = [];
  e.chunkIds.forEach((c) => units.push(`chunk:${c}`));
  e.evidence.forEach((v) => units.push(`ev:${v}`));
  if (units.length === 0) e.sources.forEach((s) => units.push(`src:${s}`));
  return units;
}

export function coveredUnits(chunk: JudgedChunk, units: readonly string[]): string[] {
  const lower = chunk.text.toLowerCase();
  return units.filter((u) => {
    if (u.startsWith("chunk:")) return chunk.chunkId === u.slice(6);
    if (u.startsWith("ev:")) return lower.includes(u.slice(3).toLowerCase());
    return chunk.sourcePath.endsWith(u.slice(4));
  });
}

export interface QueryScore {
  readonly hit: boolean;
  readonly precision: number;
  readonly recall: number;
  readonly mrr: number;
  readonly ndcg3: number;
  readonly ndcg10: number;
  readonly ap: number;
}

function ndcgAt(rels: readonly number[], k: number, unitCount: number): number {
  const dcg = rels.slice(0, k).reduce((acc, r, i) => acc + r / Math.log2(i + 2), 0);
  const ideal = Math.min(unitCount, k);
  let idcg = 0;
  for (let i = 0; i < ideal; i += 1) idcg += 1 / Math.log2(i + 2);
  return idcg === 0 ? 0 : dcg / idcg;
}

/**
 * 单查询打分：hits 为按名次排序的检索结果（长度 >= topK 时仅 hitRate/precision/recall 取前 topK）
 */
export function scoreQuery(
  hits: readonly JudgedChunk[],
  expected: QaExpected,
  topK: number,
): QueryScore {
  const units = buildUnits(expected);
  const rels = hits.map((h) => (coveredUnits(h, units).length > 0 ? 1 : 0));
  const top = hits.slice(0, topK);
  const topRels = rels.slice(0, topK);
  const covered = new Set<string>();
  top.forEach((h) => coveredUnits(h, units).forEach((u) => covered.add(u)));

  const relCount = topRels.reduce<number>((a, b) => a + b, 0);
  const firstRel = rels.findIndex((r) => r === 1);

  let ap = 0;
  let seen = 0;
  topRels.forEach((r, i) => {
    if (r === 1) {
      seen += 1;
      ap += seen / (i + 1);
    }
  });
  const denom = Math.min(units.length, topK);

  return {
    hit: relCount > 0,
    precision: top.length === 0 ? 0 : relCount / top.length,
    recall: units.length === 0 ? 0 : covered.size / units.length,
    mrr: firstRel === -1 ? 0 : 1 / (firstRel + 1),
    ndcg3: ndcgAt(rels, 3, units.length),
    ndcg10: ndcgAt(rels, 10, units.length),
    ap: denom === 0 ? 0 : ap / denom,
  };
}

export function aggregate(scores: readonly QueryScore[]): RecallMetrics {
  const n = scores.length || 1;
  const mean = (f: (s: QueryScore) => number): number =>
    Math.round((scores.reduce((a, s) => a + f(s), 0) / n) * 1e6) / 1e6;
  return {
    hitRate: mean((s) => (s.hit ? 1 : 0)),
    precision: mean((s) => s.precision),
    recall: mean((s) => s.recall),
    mrr: mean((s) => s.mrr),
    ndcg3: mean((s) => s.ndcg3),
    ndcg10: mean((s) => s.ndcg10),
    map: mean((s) => s.ap),
  };
}
