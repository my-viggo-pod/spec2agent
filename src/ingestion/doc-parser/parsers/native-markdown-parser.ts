import fs from "node:fs/promises";
import path from "node:path";
import { computeContentHash } from "../../../ir/hash.js";
import { validateDocumentIR } from "../../../ir/document-ir.js";
import {
  buildApiSpecFromDocument,
  extractEndpointCandidates,
  extractMarkdownSections,
} from "../markdown-structurer.js";
import type { ParserStrategy, ParserStrategyOutput, ParseRequest } from "../types.js";

/**
 * 原生 Markdown 解析器（零子进程开销）
 */
export class NativeMarkdownParserStrategy implements ParserStrategy {
  public readonly id = "native-markdown";
  public readonly supportedFormats = ["markdown"] as const;
  public readonly priority = 10;

  public canHandle(_inputPath: string, detectedFormat: string): boolean {
    return detectedFormat === "markdown";
  }

  public async parse(req: ParseRequest): Promise<ParserStrategyOutput> {
    const tExtractStart = Date.now();
    const raw = await fs.readFile(req.inputPath, "utf8");
    const extractMs = Math.max(0, Date.now() - tExtractStart);

    const tStructStart = Date.now();
    const sections = extractMarkdownSections(raw, "md");
    const endpoints = extractEndpointCandidates(raw, req.inputPath);
    const contentHash = computeContentHash(raw);
    const docId = `doc-${contentHash.slice("sha256:".length, "sha256:".length + 12)}`;

    const document = validateDocumentIR({
      docId,
      sourceFormat: "markdown",
      classification: "structured",
      sections,
      ...(endpoints.length > 0 ? { extractedEndpoints: endpoints } : {}),
      provenance: {
        artifactId: docId,
        sourcePath: req.inputPath,
        contentHash,
        producer: `api-forge/${this.id}`,
        producedAt: new Date().toISOString(),
        pageOrLineRef: `L1-L${raw.split(/\r?\n/).length}`,
      },
    });
    const structureMs = Math.max(0, Date.now() - tStructStart);

    const apiSpec = buildApiSpecFromDocument(document);

    return {
      document,
      markdown: raw,
      apiSpec,
      spans: [
        { stage: "classify", durationMs: 0, detail: { format: "markdown" } },
        { stage: "extract", durationMs: extractMs, detail: { bytes: Buffer.byteLength(raw) } },
        { stage: "ocr", durationMs: 0, detail: { skipped: true } },
        { stage: "structure", durationMs: structureMs, detail: { sections: sections.length } },
      ],
    };
  }
}
