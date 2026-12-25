import fs from "node:fs";
import path from "node:path";
import { WireError } from "../../../core/exit-codes.js";
import { resolvePackageRoot } from "../../../core/package-root.js";
import { validateDocumentIR, type DocumentPage } from "../../../ir/document-ir.js";
import { computeContentHash } from "../../../ir/hash.js";
import { resolveExecutableName } from "../../../runtime/platform.js";
import { SubprocessRunner } from "../../../runtime/subprocess-runner.js";
import {
  buildApiSpecFromDocument,
  extractEndpointCandidates,
  extractMarkdownSections,
} from "../markdown-structurer.js";
import { PaddleOcrSubprocessBackend } from "../ocr/paddle-ocr-backend.js";
import type {
  OcrBackend,
  ParseRequest,
  ParserStrategy,
  ParserStrategyOutput,
  ParseSpan,
} from "../types.js";

interface DetectPdfJsonOutput {
  readonly pdf_type: "text_based" | "scanned" | "image_based" | "mixed";
  readonly page_count: number;
  readonly pages_sampled?: number;
  readonly pages_with_text?: number;
  readonly confidence?: number;
  readonly ocr_recommended?: boolean;
  readonly pages_needing_ocr?: readonly number[];
  readonly ocr_reasons_by_page?: ReadonlyArray<{
    readonly page: number;
    readonly reasons: readonly string[];
  }>;
  readonly detection_time_ms?: number;
}

interface Pdf2MdJsonOutput {
  readonly pdf_type: "text_based" | "scanned" | "image_based" | "mixed";
  readonly page_count: number;
  readonly has_text?: boolean;
  readonly processing_time_ms?: number;
  readonly pages_needing_ocr?: readonly number[];
  readonly ocr_reasons_by_page?: ReadonlyArray<{
    readonly page: number;
    readonly reasons: readonly string[];
  }>;
  readonly has_encoding_issues?: boolean;
  readonly cmap_gaps?: ReadonlyArray<{
    readonly font: string;
    readonly codes: number;
    readonly interpolated: number;
    readonly unmapped: number;
  }>;
  readonly markdown?: string;
}

function resolveBinary(envKey: string, binaryName: string): string {
  const fromEnv = process.env[envKey]?.trim();
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }
  const resolvedName = resolveExecutableName(binaryName);
  const localTool = path.join(resolvePackageRoot(), ".tools", "bin", resolvedName);
  if (fs.existsSync(localTool)) {
    return localTool;
  }
  return resolvedName;
}

function splitMarkdownByPageMarkers(
  markdown: string,
  pageCount: number,
): Map<number, string> {
  const pageMap = new Map<number, string>();
  const markerRe = /^<!--\s*Page\s+(\d+)\s*-->\s*$/gm;
  const matches = [...markdown.matchAll(markerRe)];
  if (matches.length === 0) {
    if (pageCount >= 1) {
      pageMap.set(1, markdown.trim());
    }
    return pageMap;
  }

  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i]!;
    const pageNum = Number(match[1]);
    const startIdx = (match.index ?? 0) + match[0].length;
    const endIdx =
      i + 1 < matches.length
        ? (matches[i + 1]!.index ?? markdown.length)
        : markdown.length;
    pageMap.set(pageNum, markdown.slice(startIdx, endIdx).trim());
  }
  return pageMap;
}

function hasEncodingReason(reasons: readonly string[] | undefined): boolean {
  if (!reasons || reasons.length === 0) return false;
  return reasons.some((r) => {
    const lower = r.toLowerCase();
    return (
      lower.includes("encoding") ||
      lower.includes("cmap") ||
      lower.includes("garbled") ||
      lower.includes("glyph") ||
      lower.includes("tounicode")
    );
  });
}

function mapClassification(
  pdfType: string,
): "text" | "scanned" | "mixed" {
  if (pdfType === "text_based") return "text";
  if (pdfType === "scanned" || pdfType === "image_based") return "scanned";
  return "mixed";
}

/**
 * PDF 解析策略：复用 Rust pdf-inspector (detect-pdf + pdf2md) 做智能分类与位置感知提取，
 * 仅将 pages_needing_ocr 与 encodingDamaged 页按策略路由本地 OcrBackend
 */
export class PdfInspectorParserStrategy implements ParserStrategy {
  public readonly id = "pdf-inspector";
  public readonly supportedFormats = ["pdf"] as const;
  public readonly priority = 10;
  private readonly runner: SubprocessRunner;
  private readonly defaultOcrBackend: OcrBackend;

  public constructor(
    runner = new SubprocessRunner(),
    defaultOcrBackend: OcrBackend = new PaddleOcrSubprocessBackend({ runner }),
  ) {
    this.runner = runner;
    this.defaultOcrBackend = defaultOcrBackend;
  }

  public canHandle(_inputPath: string, detectedFormat: string): boolean {
    return detectedFormat === "pdf";
  }

  public async parse(req: ParseRequest): Promise<ParserStrategyOutput> {
    const detectBin = resolveBinary("SPEC2AGENT_DETECT_PDF_BIN", "detect-pdf");
    const pdf2mdBin = resolveBinary("SPEC2AGENT_PDF2MD_BIN", "pdf2md");
    const spans: ParseSpan[] = [];

    // Stage 1: classify (10-50ms budget via detect-pdf --json)
    const classifyRes = await this.runner.run({
      command: detectBin,
      args: ["--json", req.inputPath],
      workdir: req.workdir,
      timeoutMs: 30_000,
    });
    if (classifyRes.exitCode !== 0) {
      throw new WireError(
        "PARSE_FAILED",
        `detect-pdf failed for '${path.basename(req.inputPath)}': ${classifyRes.stderr.trim() || classifyRes.stdout.trim() || "unknown error"}`,
      );
    }

    let detectOut: DetectPdfJsonOutput;
    try {
      detectOut = JSON.parse(classifyRes.stdout) as DetectPdfJsonOutput;
    } catch (err) {
      throw new WireError(
        "PARSE_FAILED",
        `Invalid JSON from detect-pdf: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const classifyLatencyMs =
      typeof detectOut.detection_time_ms === "number" &&
      Number.isFinite(detectOut.detection_time_ms)
        ? Math.max(0, detectOut.detection_time_ms)
        : classifyRes.durationMs;

    spans.push({
      stage: "classify",
      durationMs: classifyLatencyMs,
      detail: {
        pdfType: detectOut.pdf_type,
        pageCount: detectOut.page_count,
        confidence: detectOut.confidence ?? 1.0,
      },
    });

    // Stage 2: extract text layer via pdf2md --json --pages
    const extractRes = await this.runner.run({
      command: pdf2mdBin,
      args: ["--json", "--pages", req.inputPath],
      workdir: req.workdir,
      timeoutMs: 60_000,
    });
    if (extractRes.exitCode !== 0) {
      throw new WireError(
        "PARSE_FAILED",
        `pdf2md failed for '${path.basename(req.inputPath)}': ${extractRes.stderr.trim() || extractRes.stdout.trim() || "unknown error"}`,
      );
    }

    let extractOut: Pdf2MdJsonOutput;
    try {
      extractOut = JSON.parse(extractRes.stdout) as Pdf2MdJsonOutput;
    } catch (err) {
      throw new WireError(
        "PARSE_FAILED",
        `Invalid JSON from pdf2md: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const extractMs =
      typeof extractOut.processing_time_ms === "number" &&
      Number.isFinite(extractOut.processing_time_ms)
        ? Math.max(0, extractOut.processing_time_ms)
        : extractRes.durationMs;

    spans.push({
      stage: "extract",
      durationMs: extractMs,
      detail: {
        hasText: extractOut.has_text ?? false,
        hasEncodingIssues: extractOut.has_encoding_issues ?? false,
      },
    });

    const pageCount = Math.max(
      1,
      extractOut.page_count || detectOut.page_count || 1,
    );
    const pageTexts = splitMarkdownByPageMarkers(
      extractOut.markdown ?? "",
      pageCount,
    );

    const reasonsMap = new Map<number, readonly string[]>();
    for (const entry of [
      ...(detectOut.ocr_reasons_by_page ?? []),
      ...(extractOut.ocr_reasons_by_page ?? []),
    ]) {
      const prev = reasonsMap.get(entry.page) ?? [];
      reasonsMap.set(entry.page, [...new Set([...prev, ...entry.reasons])]);
    }

    const needingOcrSet = new Set<number>([
      ...(detectOut.pages_needing_ocr ?? []),
      ...(extractOut.pages_needing_ocr ?? []),
    ]);

    const pagesDamagedSet = new Set<number>();
    for (let p = 1; p <= pageCount; p += 1) {
      const pageReasons = reasonsMap.get(p);
      if (hasEncodingReason(pageReasons)) {
        pagesDamagedSet.add(p);
      }
    }
    if (extractOut.has_encoding_issues && pagesDamagedSet.size === 0) {
      for (const p of needingOcrSet) {
        pagesDamagedSet.add(p);
      }
      if (pagesDamagedSet.size === 0) {
        pagesDamagedSet.add(1);
      }
    }

    const pagesToOcr: number[] = [];
    if (req.ocrMode === "force") {
      for (let p = 1; p <= pageCount; p += 1) {
        pagesToOcr.push(p);
      }
    } else if (req.ocrMode === "auto") {
      for (let p = 1; p <= pageCount; p += 1) {
        if (needingOcrSet.has(p) || pagesDamagedSet.has(p)) {
          pagesToOcr.push(p);
        }
      }
    }

    // Stage 3: selective OCR via local OcrBackend
    const ocrBackend = req.ocrBackend ?? this.defaultOcrBackend;
    const ocrResultsByPage = new Map<
      number,
      { text: string; confidence: number; engine: string }
    >();
    const ocrStart = Date.now();
    if (pagesToOcr.length > 0) {
      const recognized = await ocrBackend.recognizePages({
        pdfPath: req.inputPath,
        workdir: req.workdir,
        pages: pagesToOcr,
      });
      for (const item of recognized) {
        ocrResultsByPage.set(item.pageNumber, {
          text: item.text,
          confidence: item.confidence,
          engine: item.engine,
        });
      }
    }
    spans.push({
      stage: "ocr",
      durationMs: Math.max(0, Date.now() - ocrStart),
      detail: {
        mode: req.ocrMode,
        routedPages: pagesToOcr,
      },
    });

    // Stage 4: structure DocumentPages & DocumentSections
    const structStart = Date.now();
    const pages: DocumentPage[] = [];
    const combinedMarkdownChunks: string[] = [];
    const defaultConfidence =
      typeof detectOut.confidence === "number" && Number.isFinite(detectOut.confidence)
        ? Math.max(0, Math.min(1, detectOut.confidence))
        : 0.95;

    for (let p = 1; p <= pageCount; p += 1) {
      const ocrEntry = ocrResultsByPage.get(p);
      const nativeText = pageTexts.get(p) ?? "";
      const encodingDamaged = pagesDamagedSet.has(p);
      const ocrHasText = ocrEntry !== undefined && ocrEntry.text.trim().length > 0;
      const ocrApplied = ocrHasText;
      const pageText = ocrHasText ? ocrEntry.text : nativeText;
      const confidence = ocrHasText ? ocrEntry.confidence : defaultConfidence;

      pages.push({
        pageNumber: p,
        text: pageText,
        ocrApplied,
        ...(ocrApplied ? { ocrEngine: ocrEntry.engine } : {}),
        confidence,
        encodingDamaged,
      });

      if (pageText.trim().length > 0) {
        combinedMarkdownChunks.push(`<!-- Page ${p} -->\n\n${pageText.trim()}`);
      }
    }

    const finalMarkdown = combinedMarkdownChunks.join("\n\n").trim();
    const sections = pages.flatMap((page) =>
      extractMarkdownSections(page.text, `p${page.pageNumber}`, page.pageNumber),
    );
    const rawBytes = await fs.promises.readFile(req.inputPath);
    const contentHash = computeContentHash(rawBytes);
    const docId = `doc-${contentHash.slice("sha256:".length, "sha256:".length + 12)}`;
    const endpoints = extractEndpointCandidates(finalMarkdown, req.inputPath);

    const document = validateDocumentIR({
      docId,
      sourceFormat: "pdf",
      classification: mapClassification(extractOut.pdf_type || detectOut.pdf_type),
      classifyLatencyMs,
      pages,
      sections,
      ...(endpoints.length > 0 ? { extractedEndpoints: endpoints } : {}),
      provenance: {
        artifactId: docId,
        sourcePath: req.inputPath,
        contentHash,
        producer: `spec2agent/${this.id}`,
        producedAt: new Date().toISOString(),
        pageOrLineRef: `P1-P${pageCount}`,
      },
    });

    spans.push({
      stage: "structure",
      durationMs: Math.max(0, Date.now() - structStart),
      detail: {
        pages: pages.length,
        sections: sections.length,
      },
    });

    return {
      document,
      markdown: finalMarkdown,
      apiSpec: buildApiSpecFromDocument(document),
      spans,
    };
  }
}
