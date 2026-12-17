import type { SearchCandidate, SearchCandidatesResult } from "../types.js";
import type { RetrievalOptions, RetrievalOutput, RetrievalStrategy } from "./types.js";
import { toHit } from "./weighted-rrf-strategy.js";

const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;

/**
 * Unicode 词元 + CJK 单字/二元组分词器，兼顾英文标识符与中文零侧车检索
 */
export function tokenizeBm25(text: string): string[] {
  const tokens: string[] = [];
  const words = text.slice(0, 8192).toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  for (const w of words) {
    if (CJK_RE.test(w)) {
      const chars = [...w];
      for (let i = 0; i < chars.length; i += 1) {
        tokens.push(chars[i]!);
        if (i + 1 < chars.length) {
          tokens.push(`${chars[i]}${chars[i + 1]}`);
        }
      }
    } else {
      tokens.push(w);
    }
  }
  return tokens;
}

export interface Bm25Document {
  readonly chunkId: string;
  readonly docId: string;
  readonly domain: string;
  readonly chunkType: string;
  readonly text: string;
  readonly sourcePath: string;
  readonly pageOrLineRef?: string;
  readonly snapshotUrl?: string;
}

interface Posting {
  readonly docIdx: number;
  readonly tf: number;
}

/**
 * O05 C1 本地无服务内存 BM25 倒排索引（F9 Beta 增量）：
 * 纯 TS Okapi BM25（k1=1.5, b=0.75），零外部依赖、零侧车，万级 chunk 检索 p95 < 50ms
 */
export class InMemoryBm25Index {
  private readonly docs: Bm25Document[] = [];
  private readonly docLengths: number[] = [];
  private readonly postings = new Map<string, Posting[]>();
  private totalLength = 0;
  private readonly k1: number;
  private readonly b: number;

  public constructor(options: { readonly k1?: number; readonly b?: number } = {}) {
    this.k1 = options.k1 ?? 1.5;
    this.b = options.b ?? 0.75;
  }

  public get size(): number {
    return this.docs.length;
  }

  public add(doc: Bm25Document): void {
    const docIdx = this.docs.length;
    this.docs.push(doc);
    const tokens = tokenizeBm25(doc.text);
    this.docLengths.push(tokens.length);
    this.totalLength += tokens.length;

    const tfMap = new Map<string, number>();
    for (const tok of tokens) {
      tfMap.set(tok, (tfMap.get(tok) ?? 0) + 1);
    }
    for (const [term, tf] of tfMap.entries()) {
      let list = this.postings.get(term);
      if (!list) {
        list = [];
        this.postings.set(term, list);
      }
      list.push({ docIdx, tf });
    }
  }

  public addMany(docs: readonly Bm25Document[]): void {
    for (const doc of docs) {
      this.add(doc);
    }
  }

  public search(
    query: string,
    options: {
      readonly domain?: string;
      readonly chunkTypes?: readonly string[];
      readonly topK?: number;
    } = {},
  ): SearchCandidate[] {
    const totalDocs = this.docs.length;
    if (totalDocs === 0) return [];

    const uniqueTerms = [...new Set(tokenizeBm25(query))].slice(0, 64);
    if (uniqueTerms.length === 0) return [];

    const avgdl = this.totalLength / totalDocs || 1;
    const typeFilter =
      options.chunkTypes && options.chunkTypes.length > 0 ? new Set(options.chunkTypes) : undefined;
    const scores = new Float64Array(totalDocs);
    const touched: number[] = [];

    for (const term of uniqueTerms) {
      const list = this.postings.get(term);
      if (!list || list.length === 0) continue;
      const df = list.length;
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
      for (let i = 0; i < list.length; i += 1) {
        const entry = list[i]!;
        const docIdx = entry.docIdx;
        const doc = this.docs[docIdx]!;
        if (options.domain && doc.domain !== options.domain) continue;
        if (typeFilter && !typeFilter.has(doc.chunkType)) continue;
        const dl = this.docLengths[docIdx]!;
        const denom = entry.tf + this.k1 * (1 - this.b + (this.b * dl) / avgdl);
        const contrib = idf * ((entry.tf * (this.k1 + 1)) / denom);
        if (scores[docIdx] === 0) {
          touched.push(docIdx);
        }
        scores[docIdx] = scores[docIdx]! + contrib;
      }
    }

    const topK = options.topK ?? 5;
    // 线性 Top-K 归并选择，避免高词频查询对全量命中做 O(N log N) 排序
    const bestIdx: number[] = [];
    const bestScore: number[] = [];
    for (let i = 0; i < touched.length; i += 1) {
      const idx = touched[i]!;
      const sc = scores[idx]!;
      if (bestIdx.length === topK && sc < bestScore[topK - 1]!) {
        continue;
      }
      let pos = bestIdx.length;
      while (pos > 0) {
        const prevScore = bestScore[pos - 1]!;
        if (
          sc > prevScore ||
          (sc === prevScore &&
            this.docs[idx]!.chunkId.localeCompare(this.docs[bestIdx[pos - 1]!]!.chunkId) < 0)
        ) {
          pos -= 1;
        } else {
          break;
        }
      }
      if (pos < topK) {
        bestIdx.splice(pos, 0, idx);
        bestScore.splice(pos, 0, sc);
        if (bestIdx.length > topK) {
          bestIdx.pop();
          bestScore.pop();
        }
      }
    }

    return bestIdx.map((docIdx, i) => {
      const d = this.docs[docIdx]!;
      return {
        chunkId: d.chunkId,
        docId: d.docId,
        domain: d.domain,
        chunkType: d.chunkType,
        text: d.text,
        sourcePath: d.sourcePath,
        ...(d.pageOrLineRef ? { pageOrLineRef: d.pageOrLineRef } : {}),
        ...(d.snapshotUrl ? { snapshotUrl: d.snapshotUrl } : {}),
        rawScore: bestScore[i]!,
      };
    });
  }
}

/**
 * 基于 InMemoryBm25Index 的纯本地无侧车 RetrievalStrategy（可在 kb query 中直接热替换默认 RRF）
 */
export class InMemoryBm25RetrievalStrategy implements RetrievalStrategy {
  public readonly id = "in-memory-bm25";
  private readonly query: string;

  public constructor(query: string) {
    this.query = query;
  }

  public fuse(candidates: SearchCandidatesResult, options: RetrievalOptions): RetrievalOutput {
    const merged = new Map<string, SearchCandidate>();
    for (const c of [...candidates.keyword, ...candidates.vector, ...(candidates.fused ?? [])]) {
      if (!merged.has(c.chunkId)) {
        merged.set(c.chunkId, c);
      }
    }

    const index = new InMemoryBm25Index();
    index.addMany(
      [...merged.values()].map((c) => ({
        chunkId: c.chunkId,
        docId: c.docId,
        domain: c.domain,
        chunkType: c.chunkType,
        text: c.text,
        sourcePath: c.sourcePath,
        ...(c.pageOrLineRef ? { pageOrLineRef: c.pageOrLineRef } : {}),
        ...(c.snapshotUrl ? { snapshotUrl: c.snapshotUrl } : {}),
      })),
    );

    const ranked = index.search(this.query, { topK: options.topK });
    const finalList =
      ranked.length > 0
        ? ranked
        : [...merged.values()]
            .sort((a, b) => b.rawScore - a.rawScore || a.chunkId.localeCompare(b.chunkId))
            .slice(0, options.topK);

    return {
      hits: finalList.map((c) => toHit(c, c.rawScore)),
      degraded: "bm25",
    };
  }
}
