import fs from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import { validateApiSpecIR } from "../../ir/api-spec-ir.js";
import { validateDocumentIR } from "../../ir/document-ir.js";
import { SubprocessRunner } from "../../runtime/subprocess-runner.js";
import { AnydocOfficeParserStrategy } from "./parsers/anydoc-office-parser.js";
import { NativeConfigParserStrategy } from "./parsers/native-config-parser.js";
import { NativeCsvBuiltinParserStrategy } from "./parsers/native-csv-parser.js";
import { NativeMarkdownParserStrategy } from "./parsers/native-markdown-parser.js";
import { PdfInspectorParserStrategy } from "./parsers/pdf-inspector-parser.js";
import { detectDocumentFormat, ParserEngineRegistry } from "./registry.js";
import type {
  ParsePipelineRequest,
  ParsePipelineResult,
  ParseSpan,
} from "./types.js";

/**
 * 构建默认的多格式文档解析引擎注册表（核心 7 类文档链，零 LLM 与零云 OCR 依赖）
 */
export function createDefaultParserRegistry(
  runner = new SubprocessRunner(),
): ParserEngineRegistry {
  const registry = new ParserEngineRegistry();
  registry.register(new PdfInspectorParserStrategy(runner), { role: "type-default" });
  registry.register(new NativeMarkdownParserStrategy(), { role: "type-default" });
  registry.register(new NativeConfigParserStrategy(), { role: "type-default" });
  registry.register(new AnydocOfficeParserStrategy(runner), { role: "type-default" });
  registry.register(new NativeCsvBuiltinParserStrategy(), { role: "builtin" });
  return registry;
}

/**
 * 文档解析主流程：格式识别 -> 策略解析 -> IR 校验 -> emit 落盘与五阶段 span 汇总
 */
export async function runParsePipeline(
  req: ParsePipelineRequest,
  registry = createDefaultParserRegistry(),
): Promise<ParsePipelineResult> {
  const safeInputPath = assertWithinWorkdir(req.workdir, req.inputPath);

  let stat;
  try {
    stat = await fs.stat(safeInputPath);
  } catch {
    throw new WireError(
      "INVALID_INPUT",
      `Input file does not exist: '${req.inputPath}'`,
      { hint: "Check --input path and --workdir boundary" },
    );
  }
  if (!stat.isFile()) {
    throw new WireError(
      "INVALID_INPUT",
      `Input path is not a regular file: '${req.inputPath}'`,
    );
  }

  const format = detectDocumentFormat(safeInputPath);
  const strategy = registry.resolve(safeInputPath, format, req.preferEngine);

  const strategyOutput = await strategy.parse({
    inputPath: safeInputPath,
    workdir: req.workdir,
    detectedFormat: format,
    ocrMode: req.ocrMode,
    ...(req.ocrBackend !== undefined ? { ocrBackend: req.ocrBackend } : {}),
  });

  const tEmitStart = Date.now();
  const validatedDoc = validateDocumentIR(strategyOutput.document);
  const validatedSpec =
    strategyOutput.apiSpec !== undefined
      ? validateApiSpecIR(strategyOutput.apiSpec)
      : undefined;

  const writtenFiles: string[] = [];
  if (req.outputDir) {
    const safeOutDir = assertWithinWorkdir(req.workdir, req.outputDir);
    await fs.mkdir(safeOutDir, { recursive: true });
    const baseName = path.basename(
      safeInputPath,
      path.extname(safeInputPath),
    );

    if (req.emit === "markdown") {
      const target = path.join(safeOutDir, `${baseName}.md`);
      await fs.writeFile(target, strategyOutput.markdown, "utf8");
      writtenFiles.push(target);
    } else if (req.emit === "ir") {
      const target = path.join(safeOutDir, `${baseName}.document-ir.json`);
      await fs.writeFile(
        target,
        `${JSON.stringify(validatedDoc, null, 2)}\n`,
        "utf8",
      );
      writtenFiles.push(target);
    } else if (req.emit === "openapi") {
      const target = path.join(safeOutDir, `${baseName}.openapi.json`);
      await fs.writeFile(
        target,
        `${JSON.stringify(validatedSpec, null, 2)}\n`,
        "utf8",
      );
      writtenFiles.push(target);
    }
  }

  const emitMs = Math.max(0, Date.now() - tEmitStart);
  const spans: ParseSpan[] = [
    ...strategyOutput.spans,
    {
      stage: "emit",
      durationMs: emitMs,
      detail: { emit: req.emit, writtenFiles: writtenFiles.length },
    },
  ];

  return {
    inputPath: safeInputPath,
    format,
    engineId: strategy.id,
    emit: req.emit,
    markdown: strategyOutput.markdown,
    document: validatedDoc,
    ...(validatedSpec !== undefined ? { apiSpec: validatedSpec } : {}),
    spans,
    writtenFiles,
  };
}
