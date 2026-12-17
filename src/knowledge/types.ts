import { z } from "zod";
import { WireError } from "../core/exit-codes.js";

/**
 * 统一规范 10 值 chunkType 枚举（消除 F3 与 F15 口径差异）
 */
export const ChunkTypeSchema = z.enum([
  "endpoint",
  "model",
  "heading",
  "func",
  "doc",
  "code",
  "patent",
  "news",
  "regulation",
  "social",
]);

export type ChunkType = z.infer<typeof ChunkTypeSchema>;

export const KbDomainSchema = z.enum(["api", "design", "intel"]);

export type KbDomain = z.infer<typeof KbDomainSchema>;

/**
 * 域到合法 chunkType 的隔离注册表（严禁跨库/跨域混入不兼容类型）
 */
export const DOMAIN_CHUNK_TYPES: Readonly<Record<string, readonly ChunkType[]>> = {
  api: ["endpoint", "model", "doc"],
  design: ["heading", "func", "doc", "code"],
  intel: ["patent", "news", "regulation", "social", "doc"],
};

export function validateChunkTypesForDomain(
  domain: string,
  requested?: readonly string[],
): ChunkType[] {
  const allowed = DOMAIN_CHUNK_TYPES[domain];
  if (!requested || requested.length === 0) {
    return allowed ? [...allowed] : ["doc"];
  }
  const validated: ChunkType[] = [];
  for (const item of requested) {
    const parsed = ChunkTypeSchema.safeParse(item);
    if (!parsed.success) {
      throw new WireError(
        "INVALID_INPUT",
        `Unknown chunkType '${item}'. Allowed: ${ChunkTypeSchema.options.join(", ")}`,
      );
    }
    if (allowed && !allowed.includes(parsed.data)) {
      throw new WireError(
        "INVALID_INPUT",
        `chunkType '${parsed.data}' is incompatible with domain '${domain}' (allowed: ${allowed.join(", ")})`,
      );
    }
    validated.push(parsed.data);
  }
  return validated;
}

export type ChunkTier =
  | "endpoint"
  | "model"
  | "heading"
  | "function"
  | "recursive"
  | "legacy"
  | "parent_child";

export interface RetrievalHints {
  readonly chunkType: ChunkType;
  readonly tags: readonly string[];
  readonly weight: number; // 0.0..1.0
  readonly relatedEndpoints: readonly string[];
}

export interface ChunkRecord {
  readonly id: string;
  readonly text: string;
  readonly tokenCount: number;
  readonly chunkType: ChunkType;
  readonly sourcePath: string;
  readonly contentHash: string;
  readonly pageOrLineRef?: string;
  readonly endpoint?: string;
  readonly operationId?: string;
  readonly schemaName?: string;
  readonly parentChunkId?: string;
  readonly chunkIndex: number;
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly hints?: RetrievalHints;
}

export interface TierRejection {
  readonly tier: ChunkTier;
  readonly reason: string;
}

export interface SplitDiagnostics {
  readonly selectedTier: ChunkTier;
  readonly tierChain: readonly ChunkTier[];
  readonly rejected: readonly TierRejection[];
  readonly truncated: boolean;
  readonly totalChars: number;
  readonly totalChunks: number;
}

export interface ChunkingConfig {
  readonly strategy?: "auto" | ChunkTier;
  readonly domain?: string;
  readonly parentChild?: boolean;
  readonly withRetrievalHints?: boolean;
  readonly previewCapChars?: number;
  readonly previewCapChunks?: number;
  readonly headingMaxTokens?: number;
  readonly headingOverlapTokens?: number;
  readonly functionMaxTokens?: number;
  readonly functionOverlapTokens?: number;
  readonly recursiveMaxTokens?: number;
  readonly recursiveOverlapTokens?: number;
  readonly parentMaxTokens?: number;
  readonly childMaxTokens?: number;
}

export interface ChunkSplitOutput {
  readonly chunks: readonly ChunkRecord[];
  readonly diagnostics: SplitDiagnostics;
}

/**
 * 阶段二知识化切分策略接口（C06 就地冻结）
 */
export interface ChunkingStrategy {
  readonly id: string;
  readonly supportedTiers: readonly ChunkTier[];
  splitWithDiagnostics(
    input: unknown,
    sourcePath: string,
    config?: ChunkingConfig,
  ): ChunkSplitOutput;
}

export interface EmbeddingBatchRequest {
  readonly texts: readonly string[];
  readonly modelId?: string;
}

export interface EmbeddingBatchResult {
  readonly embeddings: readonly (readonly number[])[] | null;
  readonly modelId: string | null;
  readonly dimensions: number;
  readonly degraded: "bm25" | null;
  readonly degradedReason?: string;
}

/**
 * 阶段二向量嵌入策略接口（C06 就地冻结，个人版禁止外呼公网 LLM API）
 */
export interface EmbeddingStrategy {
  readonly id: string;
  embedBatch(req: EmbeddingBatchRequest): Promise<EmbeddingBatchResult>;
}

export type ParseStatus = "pending" | "parsing" | "indexed" | "failed";

export interface ProcessConfig {
  readonly chunkTypes?: readonly ChunkType[];
  readonly parentChild?: boolean;
  readonly withRetrievalHints?: boolean;
  readonly strategy?: "auto" | ChunkTier;
  readonly embeddingModelId?: string;
}

export interface IngestDocumentInput {
  readonly sourcePath: string;
  readonly domain: string;
  readonly rawContent: string | unknown;
  readonly processConfig: ProcessConfig;
}

export interface IngestResult {
  readonly docId: string;
  readonly kbId: string;
  readonly domain: string;
  readonly contentHash: string;
  readonly parseStatus: ParseStatus;
  readonly chunkCount: number;
  readonly deduplicated: boolean;
  readonly reparsed: boolean;
  readonly processConfig: ProcessConfig;
  readonly degraded: "bm25" | null;
  readonly degradedReason?: string;
}

export interface SyncResult {
  readonly domain: string;
  readonly targetDir: string;
  readonly added: number;
  readonly updated: number;
  readonly invalidated: number;
  readonly cursor: string;
  readonly degraded: "bm25" | null;
}

/**
 * RAG 引擎统一驱动接口（C06 就地冻结，同契约双形态：WeKnora-lite / LocalSqliteFts / 远端 WeKnora）
 */
export interface RagEngineDriver {
  readonly id: string;
  ingest(
    input: IngestDocumentInput,
    embeddingStrategy: EmbeddingStrategy,
    chunker: ChunkingStrategy,
  ): Promise<IngestResult>;
  reparse(
    docId: string,
    embeddingStrategy: EmbeddingStrategy,
    chunker: ChunkingStrategy,
  ): Promise<IngestResult>;
  sync(domain: string, targetDir: string, sinceCursor?: string): Promise<SyncResult>;
  /**
   * C08 新增：检索候选召回（keyword/vector 双路或服务端已融合列表）
   */
  searchCandidates(req: SearchRequest): Promise<SearchCandidatesResult>;
  /**
   * C09 新增（可选）：导出域内文档原文与 chunk，用于召回评测级联归因
   */
  listDomainContent?(domain: string): Promise<DomainContent>;
  close?(): Promise<void>;
}

export interface DomainDocument {
  readonly docId: string;
  readonly sourcePath: string;
  /** 原文：字符串，或结构化输入（DocumentIR / OpenAPI JSON） */
  readonly rawContent: unknown;
  readonly processConfig: ProcessConfig;
}

export interface DomainContent {
  readonly documents: readonly DomainDocument[];
  readonly chunks: readonly SearchCandidate[];
}

export interface SearchRequest {
  readonly domain: string;
  readonly query: string;
  readonly chunkTypes?: readonly ChunkType[];
  readonly limit: number;
  readonly queryEmbedding?: readonly number[];
}

export interface SearchCandidate {
  readonly chunkId: string;
  readonly docId: string;
  readonly domain: string;
  readonly chunkType: string;
  readonly text: string;
  readonly sourcePath: string;
  readonly pageOrLineRef?: string;
  readonly snapshotUrl?: string;
  readonly rawScore: number;
}

export interface SearchCandidatesResult {
  readonly keyword: readonly SearchCandidate[];
  readonly vector: readonly SearchCandidate[];
  /** 服务端（WeKnora）已完成融合时给出，本地策略直接采用 */
  readonly fused?: readonly SearchCandidate[];
  readonly vectorAvailable: boolean;
}
