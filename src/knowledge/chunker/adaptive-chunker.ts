import { ApiSpecIRSchema, type ApiSpecIR } from "../../ir/api-spec-ir.js";
import { DocumentIRSchema, type DocumentIR } from "../../ir/document-ir.js";
import type {
  ChunkingConfig,
  ChunkingStrategy,
  ChunkRecord,
  ChunkSplitOutput,
  ChunkTier,
  ChunkType,
  TierRejection,
} from "../types.js";
import { DOMAIN_CHUNK_TYPES } from "../types.js";
import { splitOpenApiByEndpoints, splitOpenApiByModels } from "./openapi-chunkers.js";
import { attachHintsToChunks } from "./retrieval-hints.js";
import {
  splitByFunctions,
  splitByHeadings,
  splitParentChild,
  splitRecursively,
} from "./text-chunkers.js";

const DEFAULT_PREVIEW_CAP_CHARS = 64_000;
const DEFAULT_PREVIEW_CAP_CHUNKS = 500;

function extractPlainTextFromDocumentIr(doc: DocumentIR): string {
  if (doc.pages && doc.pages.length > 0) {
    return doc.pages
      .map((p) => `## Page ${p.pageNumber}\n\n${p.text}`)
      .join("\n\n");
  }
  return doc.sections
    .map((s) => `${"#".repeat(Math.max(1, s.level))} ${s.title}\n\n${s.content}`)
    .join("\n\n");
}

function defaultChunkTypeForDomain(domain: string | undefined): ChunkType {
  if (!domain) return "doc";
  const allowed = DOMAIN_CHUNK_TYPES[domain];
  if (!allowed || allowed.length === 0) return "doc";
  if (domain === "intel") return allowed[0]!; // patent
  return "doc";
}

/**
 * WeKnora #4 自适应切分策略编排器：
 * 依据内容形态解析 Tier 链 -> 记录 TierRejection 诊断 -> 父子分块 -> preview 截断 -> retrieval hints
 */
export class AdaptiveChunkingStrategy implements ChunkingStrategy {
  public readonly id = "weknora-adaptive-chunker";
  public readonly supportedTiers: readonly ChunkTier[] = [
    "endpoint",
    "model",
    "heading",
    "function",
    "recursive",
    "legacy",
    "parent_child",
  ];

  public splitWithDiagnostics(
    input: unknown,
    sourcePath: string,
    config: ChunkingConfig = {},
  ): ChunkSplitOutput {
    const withHints = config.withRetrievalHints ?? false;
    const capChars = config.previewCapChars;
    const capChunks = config.previewCapChunks;
    const rejected: TierRejection[] = [];

    // 1. OpenAPI ApiSpecIR 分支（端点 + 模型双层）
    const specCheck = ApiSpecIRSchema.safeParse(input);
    if (specCheck.success) {
      const spec: ApiSpecIR = specCheck.data;
      const endpointChunks = splitOpenApiByEndpoints(spec, sourcePath);
      const modelChunks = splitOpenApiByModels(
        spec,
        sourcePath,
        endpointChunks.length,
      );
      const combined = [...endpointChunks, ...modelChunks];
      const tierChain: ChunkTier[] = ["endpoint", "model"];
      if (combined.length === 0) {
        rejected.push({
          tier: "endpoint",
          reason: "OpenAPI spec contains neither paths nor components.schemas",
        });
      }
      return this.finalizeOutput(
        attachHintsToChunks(combined, withHints),
        combined.length > 0 ? (endpointChunks.length > 0 ? "endpoint" : "model") : "legacy",
        tierChain,
        rejected,
        capChars,
        capChunks,
      );
    }

    // 2. DocumentIR 或 Markdown / 纯文本分支
    let rawText = "";
    const docCheck = DocumentIRSchema.safeParse(input);
    if (docCheck.success) {
      rawText = extractPlainTextFromDocumentIr(docCheck.data);
    } else if (typeof input === "string") {
      rawText = input;
    } else {
      rawText = JSON.stringify(input, null, 2) ?? "";
    }

    const fallbackChunkType = defaultChunkTypeForDomain(config.domain);

    // 父子分块模式（4096/384）
    if (config.parentChild || config.strategy === "parent_child") {
      const parentMax = config.parentMaxTokens ?? 4096;
      const childMax = config.childMaxTokens ?? 384;
      const chunks = splitParentChild(
        rawText,
        sourcePath,
        parentMax,
        childMax,
        fallbackChunkType,
      );
      return this.finalizeOutput(
        attachHintsToChunks(chunks, withHints),
        "parent_child",
        ["parent_child"],
        rejected,
        capChars,
        capChunks,
      );
    }

    const requested = config.strategy ?? "auto";
    const tierChain: ChunkTier[] =
      requested !== "auto"
        ? [requested, "recursive"]
        : ["heading", "function", "recursive"];

    let selectedTier: ChunkTier = "recursive";
    let resultChunks: ChunkRecord[] = [];

    for (const tier of tierChain) {
      if (tier === "heading") {
        const headingChunks = splitByHeadings(
          rawText,
          sourcePath,
          config.headingMaxTokens ?? 1024,
          config.headingOverlapTokens ?? 128,
          config.domain === "intel" ? fallbackChunkType : "heading",
        );
        if (headingChunks.length > 0) {
          resultChunks = headingChunks;
          selectedTier = "heading";
          break;
        }
        rejected.push({
          tier: "heading",
          reason: "No markdown headings (#..####) detected outside code fences",
        });
      } else if (tier === "function") {
        const fnChunks = splitByFunctions(
          rawText,
          sourcePath,
          config.functionMaxTokens ?? 512,
          config.functionOverlapTokens ?? 64,
        );
        if (fnChunks.length > 0) {
          resultChunks = fnChunks;
          selectedTier = "function";
          break;
        }
        rejected.push({
          tier: "function",
          reason: "No function/class/TSDoc blocks matched",
        });
      } else if (tier === "recursive" || tier === "legacy") {
        resultChunks = splitRecursively(
          rawText,
          sourcePath,
          config.recursiveMaxTokens ?? 768,
          config.recursiveOverlapTokens ?? 128,
          fallbackChunkType,
        );
        selectedTier = tier;
        break;
      }
    }

    return this.finalizeOutput(
      attachHintsToChunks(resultChunks, withHints),
      selectedTier,
      tierChain,
      rejected,
      capChars,
      capChunks,
    );
  }

  private finalizeOutput(
    chunks: ChunkRecord[],
    selectedTier: ChunkTier,
    tierChain: ChunkTier[],
    rejected: TierRejection[],
    capChars?: number,
    capChunks?: number,
  ): ChunkSplitOutput {
    const effectiveCapChars = capChars ?? Number.POSITIVE_INFINITY;
    const effectiveCapChunks = capChunks ?? Number.POSITIVE_INFINITY;

    let accChars = 0;
    let truncated = false;
    const bounded: ChunkRecord[] = [];

    for (const chunk of chunks) {
      if (bounded.length >= effectiveCapChunks) {
        truncated = true;
        break;
      }
      if (accChars + chunk.text.length > effectiveCapChars && bounded.length > 0) {
        truncated = true;
        break;
      }
      if (chunk.text.length > effectiveCapChars) {
        const slicedText = chunk.text.slice(0, effectiveCapChars);
        bounded.push({ ...chunk, text: slicedText });
        accChars += slicedText.length;
        truncated = true;
        break;
      }
      bounded.push(chunk);
      accChars += chunk.text.length;
    }

    return {
      chunks: bounded,
      diagnostics: {
        selectedTier,
        tierChain,
        rejected,
        truncated,
        totalChars: accChars,
        totalChunks: bounded.length,
      },
    };
  }
}

export const DEFAULT_PREVIEW_LIMITS = {
  maxChars: DEFAULT_PREVIEW_CAP_CHARS,
  maxChunks: DEFAULT_PREVIEW_CAP_CHUNKS,
} as const;
