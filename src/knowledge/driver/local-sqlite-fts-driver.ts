import fs from "node:fs";
import fsp from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { WireError } from "../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import { computeContentHash } from "../../ir/hash.js";
import { validateChunkTypesForDomain } from "../types.js";
import type {
  ChunkingStrategy,
  ChunkRecord,
  EmbeddingStrategy,
  IngestDocumentInput,
  IngestResult,
  ParseStatus,
  ProcessConfig,
  RagEngineDriver,
  SyncResult,
} from "../types.js";

let cachedSqliteModule: typeof import("node:sqlite") | undefined;

function loadSqliteModule(): typeof import("node:sqlite") {
  if (cachedSqliteModule) return cachedSqliteModule;
  const require = createRequire(import.meta.url);
  // 抑制 Node v22 首次加载 node:sqlite 往 stderr 注入的 ExperimentalWarning，保持 CLI Wire stderr 纯净
  const originalEmitWarning = process.emitWarning.bind(process);
  process.emitWarning = ((warning: unknown, ...rest: unknown[]) => {
    const msg = typeof warning === "string" ? warning : String((warning as Error)?.message ?? warning);
    const kind = typeof rest[0] === "string" ? rest[0] : (rest[0] as { type?: string } | undefined)?.type;
    if ((kind === "ExperimentalWarning" || msg.includes("ExperimentalWarning")) && msg.includes("SQLite")) {
      return;
    }
    return (originalEmitWarning as (...args: unknown[]) => void)(warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    cachedSqliteModule = require("node:sqlite") as typeof import("node:sqlite");
    return cachedSqliteModule;
  } finally {
    process.emitWarning = originalEmitWarning;
  }
}

/**
 * 基于 Node 22 原生 node:sqlite + FTS5 的零 Docker 个人默认 RAG 存储与增量同步驱动
 */
export class LocalSqliteFtsDriver implements RagEngineDriver {
  public readonly id = "local-sqlite";
  private readonly dbPath: string;
  private readonly workdir: string;
  private db: DatabaseSyncType | undefined;

  public constructor(dbPath: string, workdir: string) {
    this.dbPath = assertWithinWorkdir(workdir, dbPath);
    this.workdir = workdir;
  }

  private getDb(): DatabaseSyncType {
    if (this.db) return this.db;
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const { DatabaseSync } = loadSqliteModule();
    const db = new DatabaseSync(this.dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS knowledge_bases (
        id TEXT PRIMARY KEY,
        domain TEXT NOT NULL UNIQUE,
        embedding_model_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        kb_id TEXT NOT NULL,
        domain TEXT NOT NULL,
        source_path TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        raw_content TEXT NOT NULL,
        parse_status TEXT NOT NULL,
        process_config_json TEXT NOT NULL,
        embedding_model_id TEXT,
        degraded TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(domain, content_hash)
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        domain TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        chunk_type TEXT NOT NULL,
        text TEXT NOT NULL,
        token_count INTEGER NOT NULL,
        metadata_json TEXT NOT NULL,
        embedding_json TEXT,
        parent_chunk_id TEXT
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        chunk_id UNINDEXED,
        domain UNINDEXED,
        text
      );
      CREATE TABLE IF NOT EXISTS sync_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        domain TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        action TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    this.db = db;
    return db;
  }

  private ensureKnowledgeBase(
    db: DatabaseSyncType,
    domain: string,
    embeddingModelId?: string,
  ): string {
    const existing = db
      .prepare("SELECT id, embedding_model_id FROM knowledge_bases WHERE domain = ?")
      .get(domain) as { id: string; embedding_model_id: string | null } | undefined;

    if (existing) {
      if (embeddingModelId && existing.embedding_model_id !== embeddingModelId) {
        db.prepare(
          "UPDATE knowledge_bases SET embedding_model_id = ? WHERE id = ?",
        ).run(embeddingModelId, existing.id);
      }
      return existing.id;
    }

    const kbId = `kb-${domain}`;
    db.prepare(
      "INSERT INTO knowledge_bases (id, domain, embedding_model_id, created_at) VALUES (?, ?, ?, ?)",
    ).run(kbId, domain, embeddingModelId ?? null, new Date().toISOString());
    return kbId;
  }

  public async ingest(
    input: IngestDocumentInput,
    embeddingStrategy: EmbeddingStrategy,
    chunker: ChunkingStrategy,
  ): Promise<IngestResult> {
    validateChunkTypesForDomain(input.domain, input.processConfig.chunkTypes);

    const serializedRaw =
      typeof input.rawContent === "string"
        ? input.rawContent
        : JSON.stringify(input.rawContent);
    const contentHash = computeContentHash(input.rawContent);
    const db = this.getDb();
    const kbId = this.ensureKnowledgeBase(
      db,
      input.domain,
      input.processConfig.embeddingModelId,
    );

    const existing = db
      .prepare(
        "SELECT id, parse_status, process_config_json, degraded FROM documents WHERE domain = ? AND content_hash = ?",
      )
      .get(input.domain, contentHash) as
      | {
          id: string;
          parse_status: ParseStatus;
          process_config_json: string;
          degraded: string | null;
        }
      | undefined;

    if (existing && existing.parse_status === "indexed") {
      const countRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM chunks WHERE doc_id = ?")
        .get(existing.id) as { cnt: number };
      return {
        docId: existing.id,
        kbId,
        domain: input.domain,
        contentHash,
        parseStatus: existing.parse_status,
        chunkCount: Number(countRow.cnt),
        deduplicated: true,
        reparsed: false,
        processConfig: JSON.parse(existing.process_config_json) as ProcessConfig,
        degraded: existing.degraded === "bm25" ? "bm25" : null,
      };
    }

    const docId =
      existing?.id ??
      `doc-${input.domain}-${contentHash.slice("sha256:".length, "sha256:".length + 12)}`;
    const now = new Date().toISOString();
    const action = existing ? "updated" : "added";

    if (!existing) {
      db.prepare(
        `INSERT INTO documents
          (id, kb_id, domain, source_path, content_hash, raw_content, parse_status, process_config_json, embedding_model_id, degraded, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'parsing', ?, ?, NULL, ?, ?)`,
      ).run(
        docId,
        kbId,
        input.domain,
        input.sourcePath,
        contentHash,
        serializedRaw,
        JSON.stringify(input.processConfig),
        input.processConfig.embeddingModelId ?? null,
        now,
        now,
      );
    } else {
      db.prepare(
        "UPDATE documents SET parse_status = 'parsing', updated_at = ? WHERE id = ?",
      ).run(now, docId);
    }

    return this.executeChunkAndPersist({
      db,
      docId,
      kbId,
      domain: input.domain,
      sourcePath: input.sourcePath,
      rawContent: input.rawContent,
      contentHash,
      processConfig: input.processConfig,
      embeddingStrategy,
      chunker,
      action,
      reparsed: false,
    });
  }

  public async reparse(
    docId: string,
    embeddingStrategy: EmbeddingStrategy,
    chunker: ChunkingStrategy,
  ): Promise<IngestResult> {
    const db = this.getDb();
    const row = db
      .prepare(
        "SELECT id, kb_id, domain, source_path, content_hash, raw_content, process_config_json FROM documents WHERE id = ?",
      )
      .get(docId) as
      | {
          id: string;
          kb_id: string;
          domain: string;
          source_path: string;
          content_hash: string;
          raw_content: string;
          process_config_json: string;
        }
      | undefined;

    if (!row) {
      throw new WireError("INVALID_INPUT", `Document '${docId}' not found for reparse`, {
        hint: "Provide a valid docId returned by a previous ingest run",
      });
    }

    // 吸收 WeKnora PR #7039：reparse 严格继承原文档的 process_config
    const inheritedConfig = JSON.parse(row.process_config_json) as ProcessConfig;
    let parsedInput: unknown = row.raw_content;
    if (row.raw_content.trim().startsWith("{")) {
      try {
        parsedInput = JSON.parse(row.raw_content);
      } catch {
        parsedInput = row.raw_content;
      }
    }

    db.prepare(
      "UPDATE documents SET parse_status = 'parsing', updated_at = ? WHERE id = ?",
    ).run(new Date().toISOString(), docId);

    return this.executeChunkAndPersist({
      db,
      docId: row.id,
      kbId: row.kb_id,
      domain: row.domain,
      sourcePath: row.source_path,
      rawContent: parsedInput,
      contentHash: row.content_hash,
      processConfig: inheritedConfig,
      embeddingStrategy,
      chunker,
      action: "updated",
      reparsed: true,
    });
  }

  private async executeChunkAndPersist(params: {
    db: DatabaseSyncType;
    docId: string;
    kbId: string;
    domain: string;
    sourcePath: string;
    rawContent: unknown;
    contentHash: string;
    processConfig: ProcessConfig;
    embeddingStrategy: EmbeddingStrategy;
    chunker: ChunkingStrategy;
    action: "added" | "updated";
    reparsed: boolean;
  }): Promise<IngestResult> {
    const { db, docId, domain, processConfig } = params;

    try {
      const splitOut = params.chunker.splitWithDiagnostics(
        params.rawContent,
        params.sourcePath,
        {
          domain,
          strategy: processConfig.strategy,
          parentChild: processConfig.parentChild,
          withRetrievalHints: processConfig.withRetrievalHints ?? true,
        },
      );

      let chunks: readonly ChunkRecord[] = splitOut.chunks;
      if (processConfig.chunkTypes && processConfig.chunkTypes.length > 0) {
        const allowSet = new Set(processConfig.chunkTypes);
        const filtered = chunks.filter((c) => allowSet.has(c.chunkType));
        if (filtered.length > 0) {
          chunks = filtered;
        }
      }

      const embOut = await params.embeddingStrategy.embedBatch({
        texts: chunks.map((c) => c.text),
        ...(processConfig.embeddingModelId
          ? { modelId: processConfig.embeddingModelId }
          : {}),
      });

      const now = new Date().toISOString();
      db.exec("BEGIN");
      try {
        // 清理旧 chunk 与 FTS 记录（支持幂等更新与 reparse）
        const oldChunks = db
          .prepare("SELECT id FROM chunks WHERE doc_id = ?")
          .all(docId) as Array<{ id: string }>;
        const delFtsStmt = db.prepare("DELETE FROM chunks_fts WHERE chunk_id = ?");
        for (const old of oldChunks) {
          delFtsStmt.run(old.id);
        }
        db.prepare("DELETE FROM chunks WHERE doc_id = ?").run(docId);

        const insChunk = db.prepare(
          `INSERT INTO chunks
            (id, doc_id, domain, chunk_index, chunk_type, text, token_count, metadata_json, embedding_json, parent_chunk_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const insFts = db.prepare(
          "INSERT INTO chunks_fts (chunk_id, domain, text) VALUES (?, ?, ?)",
        );

        for (let i = 0; i < chunks.length; i += 1) {
          const c = chunks[i]!;
          const chunkPk = `${docId}::${i}::${c.contentHash.slice("sha256:".length, "sha256:".length + 8)}`;
          const vec = embOut.embeddings ? embOut.embeddings[i] ?? null : null;
          const meta = {
            sourcePath: c.sourcePath,
            contentHash: c.contentHash,
            chunkType: c.chunkType,
            ...(c.endpoint ? { endpoint: c.endpoint } : {}),
            ...(c.operationId ? { operationId: c.operationId } : {}),
            ...(c.schemaName ? { schemaName: c.schemaName } : {}),
            ...(c.pageOrLineRef ? { pageOrLineRef: c.pageOrLineRef } : {}),
            ...(c.hints ? { hints: c.hints } : {}),
          };
          insChunk.run(
            chunkPk,
            docId,
            domain,
            i,
            c.chunkType,
            c.text,
            c.tokenCount,
            JSON.stringify(meta),
            vec ? JSON.stringify(vec) : null,
            c.parentChunkId ?? null,
          );
          insFts.run(chunkPk, domain, c.text);
        }

        db.prepare(
          "UPDATE documents SET parse_status = 'indexed', degraded = ?, updated_at = ? WHERE id = ?",
        ).run(embOut.degraded, now, docId);

        db.prepare(
          "INSERT INTO sync_events (domain, doc_id, action, content_hash, created_at) VALUES (?, ?, ?, ?, ?)",
        ).run(domain, docId, params.action, params.contentHash, now);

        db.exec("COMMIT");
      } catch (txErr) {
        db.exec("ROLLBACK");
        throw txErr;
      }

      return {
        docId,
        kbId: params.kbId,
        domain,
        contentHash: params.contentHash,
        parseStatus: "indexed",
        chunkCount: chunks.length,
        deduplicated: false,
        reparsed: params.reparsed,
        processConfig,
        degraded: embOut.degraded,
        ...(embOut.degradedReason !== undefined
          ? { degradedReason: embOut.degradedReason }
          : {}),
      };
    } catch (err) {
      db.prepare(
        "UPDATE documents SET parse_status = 'failed', updated_at = ? WHERE id = ?",
      ).run(new Date().toISOString(), docId);
      throw err;
    }
  }

  public async sync(
    domain: string,
    targetDir: string,
    sinceCursor?: string,
  ): Promise<SyncResult> {
    const db = this.getDb();
    const safeTarget = assertWithinWorkdir(this.workdir, targetDir);
    await fsp.mkdir(safeTarget, { recursive: true });

    let sinceSeq = 0;
    if (sinceCursor !== undefined && sinceCursor.trim().length > 0) {
      const parsed = Number(sinceCursor);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new WireError(
          "INVALID_ARGUMENT",
          `Invalid --since cursor '${sinceCursor}'`,
        );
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
            metadata: JSON.parse(r.metadata_json),
          }),
        );
      }
    }

    const degradedRow = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM documents WHERE domain = ? AND degraded = 'bm25'",
      )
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

  public async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = undefined;
    }
  }
}
