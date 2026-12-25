import type { DocumentIR } from "../../ir/document-ir.js";
import { DOMAIN_CHUNK_TYPES, type ChunkType } from "../types.js";

/**
 * 将 DocumentIR 统一渲染为纯文本/Markdown（优先使用 pages，其次 sections）
 */
export function extractPlainTextFromDocumentIr(doc: DocumentIR): string {
  if (doc.pages && doc.pages.length > 0) {
    return doc.pages
      .map((p) => `## Page ${p.pageNumber}\n\n${p.text}`)
      .join("\n\n");
  }
  return doc.sections
    .map((s) => `${"#".repeat(Math.max(1, s.level))} ${s.title}\n\n${s.content}`)
    .join("\n\n");
}

/**
 * 根据知识库领域返回默认分块类型（intel 领域回退为 patent，其余默认 doc）
 */
export function defaultChunkTypeForDomain(domain: string | undefined): ChunkType {
  if (!domain) return "doc";
  const allowed = DOMAIN_CHUNK_TYPES[domain];
  if (!allowed || allowed.length === 0) return "doc";
  if (domain === "intel") return allowed[0]!;
  return "doc";
}
