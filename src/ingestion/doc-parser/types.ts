import type { ApiSpecIR } from "../../ir/api-spec-ir.js";
import type { DocumentFormat, DocumentIR } from "../../ir/document-ir.js";

/**
 * 解析五阶段 Span 时间线（参照 WeKnora #5）
 */
export type ParseStage = "classify" | "extract" | "ocr" | "structure" | "emit";

export type OcrMode = "auto" | "force" | "off";

export type ParseEmitFormat = "markdown" | "ir" | "openapi";

export interface ParseSpan {
  readonly stage: ParseStage;
  readonly durationMs: number;
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface OcrPageRequest {
  readonly pdfPath: string;
  readonly workdir: string;
  readonly pages: readonly number[];
}

export interface OcrPageResult {
  readonly pageNumber: number;
  readonly text: string;
  readonly confidence: number;
  readonly engine: string;
}

/**
 * 本地 OCR 后端抽象（免费层为 PaddleOCR PP-OCRv6 Small，严禁云 OCR 外呼）
 */
export interface OcrBackend {
  readonly engineName: string;
  recognizePages(req: OcrPageRequest): Promise<readonly OcrPageResult[]>;
}

export interface ParseRequest {
  readonly inputPath: string;
  readonly workdir: string;
  readonly detectedFormat: DocumentFormat;
  readonly ocrMode: OcrMode;
  readonly ocrBackend?: OcrBackend;
}

export interface ParserStrategyOutput {
  readonly document: DocumentIR;
  readonly markdown: string;
  readonly apiSpec?: ApiSpecIR;
  readonly spans: readonly ParseSpan[];
}

/**
 * 阶段一文档解析器策略接口（C04 就地冻结）
 */
export interface ParserStrategy {
  readonly id: string;
  readonly supportedFormats: readonly DocumentFormat[];
  readonly priority?: number;
  canHandle(inputPath: string, detectedFormat: DocumentFormat): boolean;
  parse(req: ParseRequest): Promise<ParserStrategyOutput>;
}

export interface ParsePipelineRequest {
  readonly inputPath: string;
  readonly workdir: string;
  readonly emit: ParseEmitFormat;
  readonly ocrMode: OcrMode;
  readonly outputDir?: string;
  readonly preferEngine?: string;
  readonly ocrBackend?: OcrBackend;
}

export interface ParsePipelineResult {
  readonly inputPath: string;
  readonly format: DocumentFormat;
  readonly engineId: string;
  readonly emit: ParseEmitFormat;
  readonly markdown: string;
  readonly document: DocumentIR;
  readonly apiSpec?: ApiSpecIR;
  readonly spans: readonly ParseSpan[];
  readonly writtenFiles: readonly string[];
}
