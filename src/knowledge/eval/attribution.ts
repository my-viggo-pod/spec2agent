import { WireError } from "../../core/exit-codes.js";
import type { ChunkingStrategy, DomainContent, DomainDocument } from "../types.js";
import type { AttributionCategory, MissedItem, QaRecord } from "./types.js";

const OCR_CONFIDENCE_THRESHOLD = 0.8;

function stringify(raw: unknown): string {
  return typeof raw === "string" ? raw : JSON.stringify(raw);
}

/** 读取 DocumentIR 风格原文的最小页置信度（无则返回 null） */
function minPageConfidence(raw: unknown): number | null {
  if (!raw || typeof raw !== "object") return null;
  const pages = (raw as { pages?: unknown }).pages;
  if (!Array.isArray(pages)) return null;
  const vals = pages
    .map((p) => (p as { confidence?: unknown }).confidence)
    .filter((c): c is number => typeof c === "number");
  return vals.length > 0 ? Math.min(...vals) : null;
}

function relevantDocs(qa: QaRecord, content: DomainContent): readonly DomainDocument[] {
  if (qa.expected.sources.length === 0) return content.documents;
  const matched = content.documents.filter((d) =>
    qa.expected.sources.some((s) => d.sourcePath.endsWith(s)),
  );
  return matched.length > 0 ? matched : content.documents;
}

/**
 * OHR-Bench 级联归因：解析(OCR) -> 切分 -> 检索
 */
export function attributeMiss(
  qa: QaRecord,
  content: DomainContent,
  chunker: ChunkingStrategy,
  domain: string,
): NonNullable<MissedItem["attribution"]> {
  let evidence = [...qa.expected.evidence];
  if (evidence.length === 0 && qa.expected.chunkIds.length > 0) {
    evidence = content.chunks
      .filter((c) => qa.expected.chunkIds.includes(c.chunkId))
      .map((c) => c.text);
  }
  if (evidence.length === 0) {
    return { category: "unknown", reason: "No evidence strings available for cascade attribution" };
  }

  const docs = relevantDocs(qa, content);
  const docIds = new Set(docs.map((d) => d.docId));
  const rawLower = docs.map((d) => stringify(d.rawContent).toLowerCase());
  const inRaw = evidence.every((e) => rawLower.some((r) => r.includes(e.toLowerCase())));

  if (!inRaw) {
    const confs = docs
      .map((d) => minPageConfidence(d.rawContent))
      .filter((c): c is number => c !== null);
    const minConf = confs.length > 0 ? Math.min(...confs) : null;
    if (minConf !== null && minConf < OCR_CONFIDENCE_THRESHOLD) {
      return {
        category: "ocr_error",
        reason: `Evidence missing from parsed source; min page confidence ${minConf.toFixed(2)} < ${OCR_CONFIDENCE_THRESHOLD}`,
      };
    }
    return { category: "unknown", reason: "Evidence missing from parsed source without low OCR confidence" };
  }

  const chunkTexts = content.chunks.filter((c) => docIds.has(c.docId)).map((c) => c.text.toLowerCase());
  const inChunks = evidence.every((e) => chunkTexts.some((t) => t.includes(e.toLowerCase())));
  if (!inChunks) {
    const rejections: Array<{ tier: string; reason: string }> = [];
    for (const d of docs) {
      try {
        const out = chunker.splitWithDiagnostics(d.rawContent, d.sourcePath, {
          domain,
          ...(d.processConfig.strategy ? { strategy: d.processConfig.strategy } : {}),
        });
        out.diagnostics.rejected.forEach((r) => rejections.push({ tier: r.tier, reason: r.reason }));
        if (out.diagnostics.truncated) {
          rejections.push({ tier: out.diagnostics.selectedTier, reason: "truncated by preview cap" });
        }
      } catch (err) {
        if (err instanceof WireError) throw err;
      }
    }
    return {
      category: "chunking_loss",
      reason: "Evidence present in source but absent from every stored chunk",
      tierRejections: rejections,
    };
  }

  return {
    category: "embedding_miss" satisfies AttributionCategory,
    reason: "Evidence is indexed in chunks but was not retrieved within top-k",
  };
}
