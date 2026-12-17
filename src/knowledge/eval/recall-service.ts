import { WireError } from "../../core/exit-codes.js";
import type { ChunkingStrategy, EmbeddingStrategy, RagEngineDriver } from "../types.js";
import { runKbQuery } from "../retrieval/query-service.js";
import { attributeMiss } from "./attribution.js";
import { aggregate, scoreQuery, type QueryScore } from "./metrics.js";
import type { AttributionCategory, MissedItem, QaRecord, RecallReport } from "./types.js";

export interface RecallTestInput {
  readonly driver: RagEngineDriver;
  readonly embedding?: EmbeddingStrategy;
  readonly chunker?: ChunkingStrategy;
  readonly domain: string;
  readonly dataset: readonly QaRecord[];
  readonly topK?: number;
  readonly withAttribution?: boolean;
}

/**
 * F10 召回评测：只读，复用 C08 查询链路（含 BM25 兜底）
 */
export async function runRecallTest(input: RecallTestInput): Promise<RecallReport> {
  const topK = input.topK ?? 5;
  if (!Number.isInteger(topK) || topK < 1 || topK > 100) {
    throw new WireError("INVALID_ARGUMENT", "--top-k must be an integer between 1 and 100");
  }
  const fetchK = Math.max(topK, 10);

  let content;
  if (input.withAttribution) {
    if (!input.driver.listDomainContent || !input.chunker) {
      throw new WireError(
        "INVALID_ARGUMENT",
        `Driver '${input.driver.id}' does not support --with-attribution`,
        { hint: "Use --driver local-sqlite for cascade attribution" },
      );
    }
    content = await input.driver.listDomainContent(input.domain);
  }

  const scores: QueryScore[] = [];
  const missed: MissedItem[] = [];
  const counts: Record<AttributionCategory, number> = {
    ocr_error: 0,
    chunking_loss: 0,
    embedding_miss: 0,
    unknown: 0,
  };
  let degraded: "bm25" | null = null;

  for (const qa of input.dataset) {
    const out = await runKbQuery({
      driver: input.driver,
      ...(input.embedding ? { embedding: input.embedding } : {}),
      query: qa.question,
      domain: input.domain,
      topK: fetchK,
    });
    if (out.degraded === "bm25") degraded = "bm25";
    const judged = out.hits.map((h) => ({
      chunkId: h.chunkId,
      text: h.text,
      sourcePath: h.citation.source,
    }));
    const score = scoreQuery(judged, qa.expected, topK);
    scores.push(score);
    if (!score.hit) {
      if (content && input.chunker) {
        const attribution = attributeMiss(qa, content, input.chunker, input.domain);
        counts[attribution.category] += 1;
        missed.push({ question: qa.question, attribution });
      } else {
        missed.push({ question: qa.question });
      }
    }
  }

  return {
    domain: input.domain,
    totalQueries: input.dataset.length,
    topK,
    metrics: aggregate(scores),
    missed,
    ...(content ? { attribution: { counts } } : {}),
    degraded,
  };
}
