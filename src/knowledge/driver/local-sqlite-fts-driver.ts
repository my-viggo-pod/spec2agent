import { pathToFileURL } from "node:url";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { WireError } from "../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import { computeContentHash } from "../../ir/hash.js";
import { validateChunkTypesForDomain } from "../types.js";
import type {
  ChunkingStrategy,
  ChunkRecord,
  DomainContent,
  EmbeddingStrategy,
  IngestDocumentInput,
  IngestResult,
  ParseStatus,
  ProcessConfig,
  RagEngineDriver,
  SearchCandidatesResult,
  SearchRequest,
  SyncResult,
} from "../types.js";
import { ensureKnowledgeBase, openLocalSqliteDb, parseStoredJson } from "./sqlite-schema.js";
import { listLocalDomainContent, searchLocalCandidates } from "./sqlite-search.js";
import { syncDomainIncrements } from "./sqlite-sync.js";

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
    this.db = openLocalSqliteDb(this.dbPath);
    return this.db;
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
    const kbId = ensureKnowledgeBase(db, input.domain, input.processConfig.embeddingModelId);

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
        processConfig: parseStoredJson<ProcessConfig>(existing.process_config_json, "documents.process_config_json", existing.id),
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
      db.prepare("UPDATE documents SET parse_status = 'parsing', updated_at = ? WHERE id = ?").run(
        now,
        docId,
      );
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
    const inheritedConfig = parseStoredJson<ProcessConfig>(row.process_config_json, "documents.process_config_json", row.id);
    let parsedInput: unknown = row.raw_content;
    if (row.raw_content.trim().startsWith("{")) {
      try {
        parsedInput = JSON.parse(row.raw_content);
      } catch {
        parsedInput = row.raw_content;
      }
    }

    db.prepare("UPDATE documents SET parse_status = 'parsing', updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      docId,
    );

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
      // C10：DocumentIR 带网页快照时，chunk 元数据回填 snapshotUrl 供 citations 回溯
      const rawProv = (params.rawContent as { provenance?: { snapshotPath?: unknown } } | null)
        ?.provenance;
      const snapshotUrl =
        rawProv && typeof rawProv.snapshotPath === "string"
          ? pathToFileURL(rawProv.snapshotPath).href
          : undefined;
      const splitOut = params.chunker.splitWithDiagnostics(params.rawContent, params.sourcePath, {
        domain,
        strategy: processConfig.strategy,
        parentChild: processConfig.parentChild,
        withRetrievalHints: processConfig.withRetrievalHints ?? true,
      });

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
        ...(processConfig.embeddingModelId ? { modelId: processConfig.embeddingModelId } : {}),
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
          const vec = embOut.embeddings ? (embOut.embeddings[i] ?? null) : null;
          const meta = {
            ...(snapshotUrl ? { snapshotUrl } : {}),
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
        ...(embOut.degradedReason !== undefined ? { degradedReason: embOut.degradedReason } : {}),
      };
    } catch (err) {
      db.prepare("UPDATE documents SET parse_status = 'failed', updated_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        docId,
      );
      throw err;
    }
  }

  public async sync(
    domain: string,
    targetDir: string,
    sinceCursor?: string,
  ): Promise<SyncResult> {
    return syncDomainIncrements(this.getDb(), this.workdir, domain, targetDir, sinceCursor);
  }

  public async searchCandidates(req: SearchRequest): Promise<SearchCandidatesResult> {
    return searchLocalCandidates(() => this.getDb(), this.dbPath, req);
  }

  public async listDomainContent(domain: string): Promise<DomainContent> {
    return listLocalDomainContent(() => this.getDb(), this.dbPath, domain);
  }

  public async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = undefined;
    }
  }
}
