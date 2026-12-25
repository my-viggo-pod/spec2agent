import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runWithStage } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import { validateApiSpecIR } from "../../ir/api-spec-ir.js";
import { validateDocumentIR, type DocumentFormat } from "../../ir/document-ir.js";
import { LlmAdapterFacade } from "../../llm/adapter-facade.js";
import { SubprocessRunner } from "../../runtime/subprocess-runner.js";
import { MarkItDownParserStrategy } from "./parsers/markitdown-parser.js";
import { MediaMetadataParserStrategy } from "./parsers/media-metadata-parser.js";
import { NativeXmlParserStrategy } from "./parsers/native-xml-parser.js";
import { ZipRecursiveParserStrategy } from "./parsers/zip-recursive-parser.js";
import { buildApiSpecFromDocument } from "./markdown-structurer.js";
import { fetchRemotePage, isHttpUrl, isYoutubeUrl, saveSnapshot } from "./snapshot.js";
import { AnydocOfficeParserStrategy } from "./parsers/anydoc-office-parser.js";
import { NativeConfigParserStrategy } from "./parsers/native-config-parser.js";
import { NativeCsvBuiltinParserStrategy } from "./parsers/native-csv-parser.js";
import { NativeMarkdownParserStrategy } from "./parsers/native-markdown-parser.js";
import { PdfInspectorParserStrategy } from "./parsers/pdf-inspector-parser.js";
import { ParserEngineRegistry } from "./registry.js";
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
  // C10：第 8–15 类扩展源
  registry.register(new MarkItDownParserStrategy(runner), { role: "type-default" });
  registry.register(new MediaMetadataParserStrategy(), { role: "type-default" });
  registry.register(new NativeXmlParserStrategy(), { role: "type-default" });
  registry.register(new ZipRecursiveParserStrategy(runner), { role: "type-default" });
  return registry;
}

/**
 * 文档解析主流程：格式识别 -> 策略解析 -> IR 校验 -> emit 落盘与五阶段 span 汇总
 */
export async function runParsePipeline(
  req: ParsePipelineRequest,
  registry = createDefaultParserRegistry(),
): Promise<ParsePipelineResult> {
  let safeInputPath: string;
  let format: DocumentFormat;
  let sourceUrl: string | undefined;
  let snapshotPath: string | undefined;
  let sourceUri: string | undefined;
  let remoteWebpage = false;

  if (req.sourceUrl) {
    if (!isHttpUrl(req.sourceUrl)) {
      throw new WireError("INVALID_ARGUMENT", `--url must be http(s): '${req.sourceUrl}'`);
    }
    sourceUri = req.sourceUrl;
    if (isYoutubeUrl(req.sourceUrl)) {
      safeInputPath = "";
      format = "youtube";
      sourceUrl = req.sourceUrl;
    } else {
      const fetched = await fetchRemotePage(req.sourceUrl, req.workdir);
      safeInputPath = fetched.snapshotPath;
      snapshotPath = fetched.snapshotPath;
      sourceUri = fetched.finalUrl;
      format = "html";
      remoteWebpage = true;
    }
  } else {
    safeInputPath = assertWithinWorkdir(req.workdir, req.inputPath);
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
    format = registry.detectFormat(safeInputPath);
    if (format === "html") {
      // 本地 HTML 同样留存原始快照
      snapshotPath = await saveSnapshot(req.workdir, await fs.readFile(safeInputPath));
      sourceUri = pathToFileURL(safeInputPath).href;
    }
  }

  const depth = req.depth ?? 0;
  // 逐层递增递归深度，确保嵌套 ZIP 严格受 MAX_ZIP_DEPTH 限制
  const makeNested = (currentDepth: number) => async (entryPath: string) => {
    const entryFormat = registry.detectFormat(entryPath);
    const entryStrategy = registry.resolve(entryPath, entryFormat);
    return entryStrategy.parse({
      inputPath: entryPath,
      workdir: req.workdir,
      detectedFormat: entryFormat,
      ocrMode: req.ocrMode,
      depth: currentDepth + 1,
      nested: makeNested(currentDepth + 1),
      ...(req.ocrBackend !== undefined ? { ocrBackend: req.ocrBackend } : {}),
    });
  };

  req.onStage?.({
    stage: "classify",
    status: "completed",
    detail: { format, remoteWebpage },
  });

  const strategy = registry.resolve(safeInputPath, format, req.preferEngine);
  const rawOutput = await runWithStage(
    req.onStage,
    "parse",
    () =>
      strategy.parse({
        inputPath: safeInputPath,
        workdir: req.workdir,
        detectedFormat: format,
        ocrMode: req.ocrMode,
        depth,
        nested: makeNested(depth),
        ...(sourceUrl !== undefined ? { sourceUrl } : {}),
        ...(req.ocrBackend !== undefined ? { ocrBackend: req.ocrBackend } : {}),
      }),
    { format, engineId: strategy.id },
    (out) => ({ format, engineId: strategy.id, pages: out.document.pages?.length ?? 0 }),
  );

  // 回填网页快照溯源（sourceUri / snapshotPath），远程页面标记为 webpage
  let strategyOutput = rawOutput;
  if (sourceUri || snapshotPath) {
    strategyOutput = {
      ...rawOutput,
      document: {
        ...rawOutput.document,
        ...(remoteWebpage ? { sourceFormat: "webpage" as const } : {}),
        provenance: {
          ...rawOutput.document.provenance,
          ...(sourceUri ? { sourceUri } : {}),
          ...(snapshotPath ? { snapshotPath } : {}),
        },
      },
    };
  }

  // 可选 LLM 增强：无 Key 时 completeOptional() 静默跳过
  let enhanced = false;
  if (req.enhance) {
    const out = await new LlmAdapterFacade().completeOptional({
      prompt: `Summarize the following document in 3 sentences:\n\n${strategyOutput.markdown.slice(0, 6000)}`,
      maxTokens: 256,
    });
    if (!out.skipped) {
      enhanced = true;
      strategyOutput = {
        ...strategyOutput,
        markdown: `${strategyOutput.markdown.trimEnd()}\n\n## AI Summary\n\n${out.result.text.trim()}\n`,
      };
    }
  }

  const tEmitStart = Date.now();
  const validatedDoc = validateDocumentIR(strategyOutput.document);
  const validatedSpec =
    strategyOutput.apiSpec !== undefined
      ? validateApiSpecIR(strategyOutput.apiSpec)
      : req.emit === "openapi"
        ? validateApiSpecIR(buildApiSpecFromDocument(validatedDoc))
        : undefined;

  const writtenFiles: string[] = [];
  if (req.outputDir) {
    const safeOutDir = assertWithinWorkdir(req.workdir, req.outputDir);
    await fs.mkdir(safeOutDir, { recursive: true });
    const baseName = safeInputPath
      ? path.basename(safeInputPath, path.extname(safeInputPath))
      : "youtube-source";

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
    inputPath: req.sourceUrl ?? safeInputPath,
    format,
    engineId: strategy.id,
    emit: req.emit,
    markdown: strategyOutput.markdown,
    document: validatedDoc,
    ...(validatedSpec !== undefined ? { apiSpec: validatedSpec } : {}),
    spans,
    writtenFiles,
    ...(enhanced ? { enhanced } : {}),
  };
}
