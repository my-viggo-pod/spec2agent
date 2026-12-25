import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { validateDocumentIR, type DocumentFormat, type DocumentIR } from "../../../ir/document-ir.js";
import { extractEndpointCandidates, extractMarkdownSections } from "../markdown-structurer.js";

export async function sha256OfFile(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  return `sha256:${createHash("sha256").update(buf).digest("hex")}`;
}

/**
 * 由 Markdown 文本构建合法 DocumentIR（非 PDF，无页级字段），默认同步提取端点候选以支持 --emit openapi
 */
export function buildDocumentFromMarkdown(opts: {
  readonly inputPath: string;
  readonly format: DocumentFormat;
  readonly markdown: string;
  readonly producer: string;
  readonly contentHash: string;
  readonly classification?: DocumentIR["classification"];
  readonly sourceUri?: string;
  readonly snapshotPath?: string;
  readonly extractEndpoints?: boolean;
}): DocumentIR {
  const docId = `doc-${opts.contentHash.slice("sha256:".length, "sha256:".length + 12)}`;
  const sections = extractMarkdownSections(opts.markdown, "ext");
  const endpoints =
    opts.extractEndpoints === false
      ? []
      : extractEndpointCandidates(opts.markdown, opts.inputPath);
  return validateDocumentIR({
    docId,
    sourceFormat: opts.format,
    classification: opts.classification ?? "unstructured",
    sections:
      sections.length > 0
        ? sections
        : [{ id: "ext-1", title: "Document Root", level: 0, content: opts.markdown.trim() || "(empty)" }],
    ...(endpoints.length > 0 ? { extractedEndpoints: endpoints } : {}),
    provenance: {
      artifactId: docId,
      sourcePath: opts.inputPath,
      contentHash: opts.contentHash,
      producer: opts.producer,
      producedAt: new Date().toISOString(),
      pageOrLineRef: `L1-L${Math.max(1, opts.markdown.split(/\r?\n/).length)}`,
      ...(opts.sourceUri ? { sourceUri: opts.sourceUri } : {}),
      ...(opts.snapshotPath ? { snapshotPath: opts.snapshotPath } : {}),
    },
  });
}
