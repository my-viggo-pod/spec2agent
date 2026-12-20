import fs from "node:fs";
import path from "node:path";
import { WireError } from "../../core/exit-codes.js";
import type { DocumentFormat } from "../../ir/document-ir.js";
import type { ParserStrategy } from "./types.js";

const EXTENSION_FORMAT_MAP: Readonly<Record<string, DocumentFormat>> = {
  ".pdf": "pdf",
  ".md": "markdown",
  ".markdown": "markdown",
  ".docx": "docx",
  ".doc": "doc",
  ".docm": "docm",
  ".xlsx": "xlsx",
  ".xls": "xls",
  ".xlsm": "xlsm",
  ".pptx": "pptx",
  ".ppt": "ppt",
  ".rtf": "rtf",
  ".odt": "odt",
  ".ods": "ods",
  ".odp": "odp",
  ".epub": "epub",
  ".csv": "csv",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".json": "json",
  ".html": "html",
  ".htm": "html",
  ".msg": "msg",
  ".ipynb": "ipynb",
  ".xml": "xml",
  ".zip": "zip",
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".gif": "image",
  ".webp": "image",
  ".bmp": "image",
  ".tif": "image",
  ".tiff": "image",
  ".mp3": "audio",
  ".wav": "audio",
  ".m4a": "audio",
  ".flac": "audio",
  ".ogg": "audio",
};

export const CORE_SUPPORTED_EXTENSIONS: readonly string[] = Object.keys(
  EXTENSION_FORMAT_MAP,
);

/**
 * 基于扩展名与常见魔数识别核心文档格式
 */
export function detectDocumentFormat(inputPath: string): DocumentFormat {
  const ext = path.extname(inputPath).toLowerCase();
  const byExt = EXTENSION_FORMAT_MAP[ext];

  // 对无扩展名或疑似误标注的文件检查 PDF 魔数头
  if (!byExt || byExt === "pdf") {
    try {
      const fd = fs.openSync(inputPath, "r");
      try {
        const header = Buffer.alloc(5);
        const bytesRead = fs.readSync(fd, header, 0, 5, 0);
        if (bytesRead === 5 && header.toString("ascii") === "%PDF-") {
          return "pdf";
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // 文件不存在或不可读时交由后续读取阶段抛出标准错误
    }
  }

  if (byExt) {
    return byExt;
  }

  throw new WireError(
    "UNSUPPORTED_FORMAT",
    `Unsupported document format for '${path.basename(inputPath)}'`,
    {
      hint: `Supported extensions: ${CORE_SUPPORTED_EXTENSIONS.join(", ")}`,
    },
  );
}

/**
 * 文档解析引擎注册表：支持按格式设置偏好引擎，并按 preferred -> type-default -> builtin 回退解析
 */
export class ParserEngineRegistry {
  private readonly strategies = new Map<string, ParserStrategy>();
  private readonly preferredEngines = new Map<DocumentFormat, string>();
  private readonly defaultEngines = new Map<DocumentFormat, string>();
  private readonly builtinEngines = new Map<DocumentFormat, string>();
  private readonly extraExtensions = new Map<string, DocumentFormat>();

  public registerExtension(ext: string, format: DocumentFormat): void {
    const normalized = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
    this.extraExtensions.set(normalized, format);
  }

  public detectFormat(inputPath: string): DocumentFormat {
    const ext = path.extname(inputPath).toLowerCase();
    const custom = this.extraExtensions.get(ext);
    if (custom) {
      return custom;
    }
    return detectDocumentFormat(inputPath);
  }

  public register(
    strategy: ParserStrategy,
    options?: { readonly role?: "type-default" | "builtin" },
  ): void {
    this.strategies.set(strategy.id, strategy);
    if (options?.role === "type-default") {
      for (const fmt of strategy.supportedFormats) {
        this.defaultEngines.set(fmt, strategy.id);
      }
    } else if (options?.role === "builtin") {
      for (const fmt of strategy.supportedFormats) {
        this.builtinEngines.set(fmt, strategy.id);
      }
    }
  }

  public setPreferEngine(format: DocumentFormat, strategyId: string): void {
    this.preferredEngines.set(format, strategyId);
  }

  public getStrategy(id: string): ParserStrategy | undefined {
    return this.strategies.get(id);
  }

  public listStrategies(): readonly ParserStrategy[] {
    return [...this.strategies.values()];
  }

  /**
   * 按 preferred -> type-default -> builtin -> 其余匹配优先级解析可用策略
   */
  public resolve(
    inputPath: string,
    format: DocumentFormat,
    overridePreferEngine?: string,
  ): ParserStrategy {
    if (format === "pdf" && overridePreferEngine === "markitdown") {
      throw new WireError(
        "INVALID_ARGUMENT",
        "PDF inputs must use specialist pdf-inspector + PaddleOCR routing, not markitdown",
      );
    }
    const candidateIds: string[] = [];
    if (overridePreferEngine) {
      candidateIds.push(overridePreferEngine);
    }
    const preferred = this.preferredEngines.get(format);
    if (preferred) {
      candidateIds.push(preferred);
    }
    const typeDefault = this.defaultEngines.get(format);
    if (typeDefault) {
      candidateIds.push(typeDefault);
    }
    const builtin = this.builtinEngines.get(format);
    if (builtin) {
      candidateIds.push(builtin);
    }

    const tried = new Set<string>();
    for (const id of candidateIds) {
      if (tried.has(id)) continue;
      tried.add(id);
      if (format === "pdf" && id === "markitdown") continue;
      const strategy = this.strategies.get(id);
      if (strategy && strategy.canHandle(inputPath, format)) {
        return strategy;
      }
    }

    const fallback = [...this.strategies.values()]
      .filter((s) => !tried.has(s.id) && !(format === "pdf" && s.id === "markitdown") && s.supportedFormats.includes(format))
      .sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100))
      .find((s) => s.canHandle(inputPath, format));

    if (fallback) {
      return fallback;
    }

    throw new WireError(
      "UNSUPPORTED_FORMAT",
      `No registered parser engine can handle format '${format}'`,
      {
        hint: `Supported formats: ${[...new Set([...this.strategies.values()].flatMap((s) => s.supportedFormats))].join(", ")}`,
      },
    );
  }
}
