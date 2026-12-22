import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { WireError } from "../../core/exit-codes.js";

let cachedSqliteModule: typeof import("node:sqlite") | undefined;

export function loadSqliteModule(): typeof import("node:sqlite") {
  if (cachedSqliteModule) return cachedSqliteModule;
  const require = createRequire(import.meta.url);
  // 抑制 Node v22 首次加载 node:sqlite 往 stderr 注入的 ExperimentalWarning，保持 CLI Wire stderr 纯净
  const originalEmitWarning = process.emitWarning.bind(process);
  process.emitWarning = ((warning: unknown, ...rest: unknown[]) => {
    const msg =
      typeof warning === "string" ? warning : String((warning as Error)?.message ?? warning);
    const kind =
      typeof rest[0] === "string"
        ? rest[0]
        : (rest[0] as { type?: string } | undefined)?.type;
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
 * 打开本地 SQLite 数据库并初始化 WAL 与核心表/FTS5 虚拟表 DDL
 */
export function openLocalSqliteDb(dbPath: string): DatabaseSyncType {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const { DatabaseSync } = loadSqliteModule();
  const db = new DatabaseSync(dbPath);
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
  return db;
}

export function ensureKnowledgeBase(
  db: DatabaseSyncType,
  domain: string,
  embeddingModelId?: string,
): string {
  const existing = db
    .prepare("SELECT id, embedding_model_id FROM knowledge_bases WHERE domain = ?")
    .get(domain) as { id: string; embedding_model_id: string | null } | undefined;

  if (existing) {
    if (embeddingModelId && existing.embedding_model_id !== embeddingModelId) {
      db.prepare("UPDATE knowledge_bases SET embedding_model_id = ? WHERE id = ?").run(
        embeddingModelId,
        existing.id,
      );
    }
    return existing.id;
  }

  const kbId = `kb-${domain}`;
  db.prepare(
    "INSERT INTO knowledge_bases (id, domain, embedding_model_id, created_at) VALUES (?, ?, ?, ?)",
  ).run(kbId, domain, embeddingModelId ?? null, new Date().toISOString());
  return kbId;
}

/**
 * 安全解析 SQLite 中持久化的 JSON 列，将损坏数据归类为不可重试的 KB_UNAVAILABLE WireError
 */
export function parseStoredJson<T>(raw: string, fieldName: string, recordId: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new WireError(
      "KB_UNAVAILABLE",
      `Corrupted JSON in SQLite field '${fieldName}' for record '${recordId}': ${err instanceof Error ? err.message : String(err)}`,
      { retryable: false, cause: err },
    );
  }
}
