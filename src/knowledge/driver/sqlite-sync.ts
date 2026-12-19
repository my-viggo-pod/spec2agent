import fsp from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { WireError } from "../../core/exit-codes.js";
import { parseStoredJson } from "./sqlite-schema.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import type { SyncResult } from "../types.js";

/**
 * 增量导出指定 domain 在 sinceCursor 之后的同步事件与对应 chunk 快照
 */
export async function syncDomainIncrements(
  db: DatabaseSyncType,
  workdir: string,
  domain: string,
  targetDir: string,
  sinceCursor?: string,
): Promise<SyncResult> {
  const safeTarget = assertWithinWorkdir(workdir, targetDir);
  await fsp.mkdir(safeTarget, { recursive: true });

  let sinceSeq = 0;
  if (sinceCursor !== undefined && sinceCursor.trim().length > 0) {
    const parsed = Number(sinceCursor);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new WireError("INVALID_ARGUMENT", `Invalid --since cursor '${sinceCursor}'`);
    }
    sinceSeq = Math.floor(parsed);
  }

  const events = db
    .prepare(
      "SELECT seq, doc_id, action, content_hash, created_at FROM sync_events WHERE domain = ? AND seq > ? ORDER BY seq ASC",
    )
    .all(domain, sinceSeq) as Array<{
    seq: number;
    doc_id: string;
    action: "added" | "updated" | "invalidated";
    content_hash: string;
    created_at: string;
  }>;

  let added = 0;
  let updated = 0;
  let invalidated = 0;
  let maxSeq = sinceSeq;
  const touchedDocIds = new Set<string>();

  for (const ev of events) {
    if (ev.seq > maxSeq) maxSeq = ev.seq;
    if (ev.action === "added") added += 1;
    else if (ev.action === "updated") updated += 1;
    else if (ev.action === "invalidated") invalidated += 1;
    touchedDocIds.add(ev.doc_id);
  }

  const exportedLines: string[] = [];
  for (const dId of touchedDocIds) {
    const rows = db
      .prepare(
        "SELECT id, chunk_type, text, metadata_json, parent_chunk_id FROM chunks WHERE doc_id = ? AND domain = ? ORDER BY chunk_index ASC",
      )
      .all(dId, domain) as Array<{
      id: string;
      chunk_type: string;
      text: string;
      metadata_json: string;
      parent_chunk_id: string | null;
    }>;
    for (const r of rows) {
      exportedLines.push(
        JSON.stringify({
          id: r.id,
          domain,
          docId: dId,
          chunkType: r.chunk_type,
          text: r.text,
          ...(r.parent_chunk_id ? { parentChunkId: r.parent_chunk_id } : {}),
          metadata: parseStoredJson<Record<string, unknown>>(r.metadata_json, "chunks.metadata_json", r.id),
        }),
      );
    }
  }

  const degradedRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM documents WHERE domain = ? AND degraded = 'bm25'")
    .get(domain) as { cnt: number };
  const degraded: "bm25" | null = Number(degradedRow.cnt) > 0 ? "bm25" : null;

  const cursor = String(maxSeq);
  await fsp.writeFile(
    path.join(safeTarget, "sync-chunks.jsonl"),
    exportedLines.length > 0 ? `${exportedLines.join("\n")}\n` : "",
    "utf8",
  );
  await fsp.writeFile(
    path.join(safeTarget, "sync-manifest.json"),
    `${JSON.stringify(
      {
        schemaVersion: "1.0",
        domain,
        cursor,
        added,
        updated,
        invalidated,
        degraded,
        syncedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  return {
    domain,
    targetDir: safeTarget,
    added,
    updated,
    invalidated,
    cursor,
    degraded,
  };
}
