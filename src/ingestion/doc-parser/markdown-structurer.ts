import path from "node:path";
import type { ApiSpecIR, ApiSpecPathItem } from "../../ir/api-spec-ir.js";
import type {
  DocumentIR,
  DocumentSection,
  HttpMethodSchema,
} from "../../ir/document-ir.js";
import type { z } from "zod";

type HttpMethod = z.infer<typeof HttpMethodSchema>;
type ExtractedEndpoint = NonNullable<DocumentIR["extractedEndpoints"]>[number];

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const ENDPOINT_RE =
  /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)\s+(\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%{}-]*)/g;

/**
 * 从 Markdown 文本解析标题章节树（保留 Lstart-Lend 行号溯源锚点）
 */
export function extractMarkdownSections(
  markdown: string,
  docPrefix = "sec",
  pageNumber?: number,
): DocumentSection[] {
  const lines = markdown.split(/\r?\n/);
  const sections: DocumentSection[] = [];
  let currentTitle = "Document Root";
  let currentLevel = 0;
  let currentStart = 1;
  let buffer: string[] = [];
  let inFence = false;
  let seq = 0;

  const flush = (endLine: number) => {
    const content = buffer.join("\n").trim();
    if (content.length === 0 && seq === 0 && currentLevel === 0) {
      return;
    }
    seq += 1;
    const ref =
      pageNumber !== undefined
        ? `P${pageNumber}:L${currentStart}-L${Math.max(currentStart, endLine)}`
        : `L${currentStart}-L${Math.max(currentStart, endLine)}`;
    sections.push({
      id: `${docPrefix}-${seq}`,
      title: currentTitle,
      level: currentLevel,
      content: content.length > 0 ? content : currentTitle,
      pageOrLineRef: ref,
    });
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      buffer.push(line);
      continue;
    }
    if (!inFence) {
      const match = HEADING_RE.exec(line);
      if (match) {
        flush(i);
        currentLevel = match[1]!.length;
        currentTitle = match[2]!.trim();
        currentStart = i + 1;
        buffer = [];
        continue;
      }
    }
    buffer.push(line);
  }

  flush(lines.length);

  if (sections.length === 0) {
    const trimmed = markdown.trim();
    sections.push({
      id: `${docPrefix}-1`,
      title: "Document",
      level: 0,
      content: trimmed,
      pageOrLineRef: pageNumber !== undefined ? `P${pageNumber}:L1` : "L1",
    });
  }

  return sections;
}

/**
 * 从 Markdown / 文本提取候选 HTTP 端点签名
 */
export function extractEndpointCandidates(
  markdown: string,
  sourceFile?: string,
): ExtractedEndpoint[] {
  const seen = new Set<string>();
  const results: ExtractedEndpoint[] = [];
  const lines = markdown.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    ENDPOINT_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = ENDPOINT_RE.exec(line)) !== null) {
      const method = match[1]! as HttpMethod;
      const endpointPath = match[2]!;
      const key = `${method} ${endpointPath}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        method,
        path: endpointPath,
        summary: line.trim().slice(0, 140),
        sourceRef: `${sourceFile ? `${path.basename(sourceFile)}:` : ""}L${i + 1}`,
      });
    }
  }

  return results;
}

/**
 * 将解析后的 DocumentIR 映射为最小合规 OpenAPI 3.0.3 ApiSpecIR（用于 --emit openapi）
 */
export function buildApiSpecFromDocument(doc: DocumentIR): ApiSpecIR {
  const paths: Record<string, ApiSpecPathItem> = {};
  const endpoints = doc.extractedEndpoints ?? [];

  for (const ep of endpoints) {
    const normalizedPath = ep.path.startsWith("/") ? ep.path : `/${ep.path}`;
    const methodKey = ep.method.toLowerCase() as
      | "get"
      | "post"
      | "put"
      | "patch"
      | "delete"
      | "head"
      | "options"
      | "trace";
    const existing = paths[normalizedPath] ?? {};
    paths[normalizedPath] = {
      ...existing,
      [methodKey]: {
        operationId: `${methodKey}_${normalizedPath.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "root"}`,
        summary: ep.summary ?? `${ep.method} ${normalizedPath}`,
        responses: {
          "200": {
            description: "Success",
          },
        },
        ...(ep.sourceRef ? { "x-source-ref": ep.sourceRef } : {}),
      },
    };
  }

  return {
    openapi: "3.0.3",
    info: {
      title: `Parsed API: ${path.basename(doc.provenance.sourcePath)}`,
      version: "1.0.0",
      description: `Extracted from ${doc.sourceFormat} document (${doc.docId})`,
      "x-provenance": doc.provenance,
    },
    paths,
  };
}
