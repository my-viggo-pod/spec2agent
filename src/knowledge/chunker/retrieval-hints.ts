import { computeContentHash } from "../../ir/hash.js";
import type { ChunkRecord, ChunkType, RetrievalHints } from "../types.js";

const DOMAIN_STOP_WORDS = new Set([
  "api",
  "v1",
  "v2",
  "v3",
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "list",
  "get",
  "the",
  "for",
  "and",
  "with",
]);

/**
 * 基于文本、端点、操作名与域语义为 Chunk 自动计算 --with-retrieval-hints 元数据
 */
export function buildRetrievalHints(params: {
  readonly chunkType: ChunkType;
  readonly text: string;
  readonly endpoint?: string;
  readonly operationId?: string;
  readonly existingTags?: readonly string[];
  readonly relatedEndpoints?: readonly string[];
}): RetrievalHints {
  const tags = new Set<string>(params.existingTags ?? []);

  if (params.endpoint) {
    const segs = params.endpoint
      .replace(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)\s+/i, "")
      .split(/[/{}\s:_-]+/)
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length >= 2 && !DOMAIN_STOP_WORDS.has(s));
    for (const seg of segs.slice(0, 4)) {
      tags.add(seg);
    }
  }

  if (params.operationId) {
    const words = params.operationId
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2 && !DOMAIN_STOP_WORDS.has(w));
    for (const w of words.slice(0, 3)) {
      tags.add(w);
    }
  }

  // 根据文本关键词提取领域标签
  const keywordRules: ReadonlyArray<[RegExp, string]> = [
    [/\b(auth|token|jwt|oauth|login)\b/i, "auth"],
    [/\b(user|account|profile)\b/i, "user"],
    [/\b(order|payment|invoice|checkout)\b/i, "commerce"],
    [/\b(schema|model|interface|type)\b/i, "schema"],
    [/\b(error|4\d\d|5\d\d)\b/i, "errors"],
  ];
  for (const [re, label] of keywordRules) {
    if (re.test(params.text)) {
      tags.add(label);
    }
  }

  if (tags.size === 0) {
    tags.add(params.chunkType);
  }

  const related = new Set<string>(params.relatedEndpoints ?? []);
  if (params.endpoint) {
    related.add(params.endpoint);
  }
  const epRe = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[A-Za-z0-9._~/{}:-]+)/g;
  let m: RegExpExecArray | null;
  while ((m = epRe.exec(params.text)) !== null) {
    related.add(`${m[1]!.toUpperCase()} ${m[2]!}`);
    if (related.size >= 8) break;
  }

  // 基于结构完整度与 chunkType 计算 [0.0, 1.0] 排序权重
  let baseWeight = 0.65;
  if (params.chunkType === "endpoint") baseWeight = 0.92;
  else if (params.chunkType === "model") baseWeight = 0.85;
  else if (params.chunkType === "func") baseWeight = 0.82;
  else if (params.chunkType === "heading") baseWeight = 0.78;

  if (related.size > 0) baseWeight += 0.04;
  if (params.text.length < 40) baseWeight -= 0.12;
  const clamped = Number(Math.max(0.0, Math.min(1.0, baseWeight)).toFixed(2));

  return {
    chunkType: params.chunkType,
    tags: [...tags].slice(0, 6),
    weight: clamped,
    relatedEndpoints: [...related],
  };
}

export function attachHintsToChunks(
  chunks: readonly ChunkRecord[],
  enabled: boolean,
): ChunkRecord[] {
  if (!enabled) {
    return chunks.map((c) => c);
  }
  return chunks.map((chunk) => {
    const hints = buildRetrievalHints({
      chunkType: chunk.chunkType,
      text: chunk.text,
      ...(chunk.endpoint ? { endpoint: chunk.endpoint } : {}),
      ...(chunk.operationId ? { operationId: chunk.operationId } : {}),
    });
    return {
      ...chunk,
      contentHash: chunk.contentHash || computeContentHash(chunk.text),
      hints,
    };
  });
}
