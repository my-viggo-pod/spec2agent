import fs from "node:fs";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { WireError } from "../../core/exit-codes.js";
import { parseStoredJson } from "./sqlite-schema.js";
import type {
  DomainContent,
  ProcessConfig,
  SearchCandidate,
  SearchCandidatesResult,
  SearchRequest,
} from "../types.js";

type ChunkSearchRow = {
  readonly id: string;
  readonly doc_id: string;
  readonly chunk_type: string;
  readonly text: string;
  readonly metadata_json: string;
  readonly embedding_json?: string | null;
};

function rowToCandidate(domain: string, r: ChunkSearchRow, rawScore: number): SearchCandidate {
  const meta = parseStoredJson<{
    sourcePath?: string;
    pageOrLineRef?: string;
    snapshotUrl?: string;
  }>(r.metadata_json, "chunks.metadata_json", r.id);
  return {
    chunkId: r.id,
    docId: r.doc_id,
    domain,
    chunkType: r.chunk_type,
    text: r.text,
    sourcePath: meta.sourcePath ?? "unknown",
    ...(meta.pageOrLineRef ? { pageOrLineRef: meta.pageOrLineRef } : {}),
    ...(meta.snapshotUrl ? { snapshotUrl: meta.snapshotUrl } : {}),
    rawScore,
  };
}

/**
 * 本地 SQLite FTS5 BM25 + 受限 CJK 回退 + 向量余弦双路候选检索
 */
export function searchLocalCandidates(
  getDb: () => DatabaseSyncType,
  dbPath: string,
  req: SearchRequest,
): SearchCandidatesResult {
  if (!fs.existsSync(dbPath)) {
    throw new WireError(
      "KB_UNAVAILABLE",
      `Knowledge base for domain '${req.domain}' not found (nothing ingested)`,
      { retryable: true, hint: "Run `spec2agent ingest` first" },
    );
  }
  try {
    const db = getDb();
    const kb = db
      .prepare("SELECT id FROM knowledge_bases WHERE domain = ?")
      .get(req.domain) as { id: string } | undefined;
    if (!kb) {
      throw new WireError(
        "KB_UNAVAILABLE",
        `Knowledge base for domain '${req.domain}' not found (nothing ingested)`,
        { retryable: true, hint: "Run `spec2agent ingest` first" },
      );
    }

    const typeFilter =
      req.chunkTypes && req.chunkTypes.length > 0
        ? ` AND c.chunk_type IN (${req.chunkTypes.map(() => "?").join(",")})`
        : "";
    const typeParams = req.chunkTypes ? [...req.chunkTypes] : [];

    // 关键词路：FTS5 bm25（词元转义 + 长度与去重上限，防 FTS 语法注入与大查询 DoS）；无命中时对 CJK 回退受限扫描
    const rawTokens = req.query.slice(0, 2048).match(/[\p{L}\p{N}_]+/gu) ?? [];
    const tokens = [...new Set(rawTokens)].slice(0, 64);
    let keyword: SearchCandidate[] = [];
    if (tokens.length > 0) {
      const match = tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(" OR ");
      const rows = db
        .prepare(
          `SELECT c.id, c.doc_id, c.chunk_type, c.text, c.metadata_json, bm25(chunks_fts) AS s
           FROM chunks_fts f JOIN chunks c ON c.id = f.chunk_id
           WHERE chunks_fts MATCH ? AND f.domain = ?${typeFilter}
           ORDER BY s ASC LIMIT ?`,
        )
        .all(match, req.domain, ...typeParams, req.limit) as Array<ChunkSearchRow & { s: number }>;
      keyword = rows.map((r) => rowToCandidate(req.domain, r, -r.s));
      if (keyword.length === 0) {
        const likeRows = db
          .prepare(
            `SELECT c.id, c.doc_id, c.chunk_type, c.text, c.metadata_json FROM chunks c
             WHERE c.domain = ?${typeFilter} LIMIT 10000`,
          )
          .all(req.domain, ...typeParams) as ChunkSearchRow[];
        keyword = likeRows
          .map((r) => ({
            r,
            hit: tokens.filter((t) => r.text.toLowerCase().includes(t.toLowerCase())).length,
          }))
          .filter((x) => x.hit > 0)
          .sort((a, b) => b.hit - a.hit || a.r.id.localeCompare(b.r.id))
          .slice(0, req.limit)
          .map((x) => rowToCandidate(req.domain, x.r, x.hit));
      }
    }

    // 向量路：仅在提供查询向量且库内存在同维度嵌入时启用
    let vector: SearchCandidate[] = [];
    let vectorAvailable = false;
    if (req.queryEmbedding && req.queryEmbedding.length > 0) {
      const q = req.queryEmbedding;
      const rows = db
        .prepare(
          `SELECT c.id, c.doc_id, c.chunk_type, c.text, c.metadata_json, c.embedding_json
           FROM chunks c WHERE c.domain = ? AND c.embedding_json IS NOT NULL${typeFilter} LIMIT 10000`,
        )
        .all(req.domain, ...typeParams) as ChunkSearchRow[];
      const scored: Array<{ r: ChunkSearchRow; sim: number }> = [];
      for (const r of rows) {
        const v = parseStoredJson<number[]>(r.embedding_json as string, "chunks.embedding_json", r.id);
        if (v.length !== q.length) continue;
        let dot = 0;
        let na = 0;
        let nb = 0;
        for (let i = 0; i < q.length; i += 1) {
          dot += q[i]! * v[i]!;
          na += q[i]! * q[i]!;
          nb += v[i]! * v[i]!;
        }
        const denom = Math.sqrt(na) * Math.sqrt(nb);
        if (denom > 0) scored.push({ r, sim: dot / denom });
      }
      if (scored.length > 0) {
        vectorAvailable = true;
        scored.sort((a, b) => b.sim - a.sim || a.r.id.localeCompare(b.r.id));
        vector = scored.slice(0, req.limit).map((x) => rowToCandidate(req.domain, x.r, x.sim));
      }
    }

    return { keyword, vector, vectorAvailable };
  } catch (err) {
    if (err instanceof WireError) throw err;
    throw new WireError(
      "KB_UNAVAILABLE",
      `Local FTS retrieval failed: ${err instanceof Error ? err.message : String(err)}`,
      { retryable: true },
    );
  }
}

/**
 * 列出指定域下所有已索引文档与分块，供 F10 召回评测与 OHR-Bench 级联归因消费
 */
export function listLocalDomainContent(
  getDb: () => DatabaseSyncType,
  dbPath: string,
  domain: string,
): DomainContent {
  if (!fs.existsSync(dbPath)) {
    throw new WireError("KB_UNAVAILABLE", `Knowledge base for domain '${domain}' not found`, {
      retryable: true,
    });
  }
  const db = getDb();
  const docRows = db
    .prepare(
      "SELECT id, source_path, raw_content, process_config_json FROM documents WHERE domain = ? AND parse_status = 'indexed' ORDER BY id",
    )
    .all(domain) as Array<{
    id: string;
    source_path: string;
    raw_content: string;
    process_config_json: string;
  }>;
  const documents = docRows.map((r) => {
    let raw: unknown = r.raw_content;
    if (r.raw_content.trim().startsWith("{")) {
      try {
        raw = JSON.parse(r.raw_content);
      } catch {
        raw = r.raw_content;
      }
    }
    return {
      docId: r.id,
      sourcePath: r.source_path,
      rawContent: raw,
      processConfig: parseStoredJson<ProcessConfig>(r.process_config_json, "documents.process_config_json", r.id),
    };
  });
  const chunkRows = db
    .prepare(
      "SELECT id, doc_id, chunk_type, text, metadata_json FROM chunks WHERE domain = ? ORDER BY doc_id, chunk_index",
    )
    .all(domain) as ChunkSearchRow[];
  const chunks: SearchCandidate[] = chunkRows.map((r) => rowToCandidate(domain, r, 0));
  return { documents, chunks };
}
