import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import { assertPluginsEnabled } from "../../core/plugin-guard.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  createDefaultParserRegistry,
  runParsePipeline,
} from "../../ingestion/doc-parser/parse-pipeline.js";
import { InputPluginRegistry } from "../../ingestion/doc-parser/plugins/plugin-loader.js";
import type {
  OcrMode,
  ParseEmitFormat,
  ParsePipelineResult,
} from "../../ingestion/doc-parser/types.js";
import { parseEnumFlag, parseFlags } from "./arg-utils.js";

interface ParseCliArgs {
  readonly inputPath: string;
  readonly sourceUrl?: string;
  readonly enhance: boolean;
  readonly emit: ParseEmitFormat;
  readonly ocrMode: OcrMode;
  readonly outputDir?: string;
  readonly preferEngine?: string;
  readonly usePlugins: boolean;
  readonly pluginId?: string;
  readonly pluginDir?: string;
}

const VALID_EMITS: readonly ParseEmitFormat[] = ["markdown", "ir", "openapi"];
const VALID_OCR_MODES: readonly OcrMode[] = ["auto", "force", "off"];

function parseParseArgs(argv: readonly string[]): ParseCliArgs {
  const f = parseFlags(
    argv,
    {
      value: [
        "--input",
        "--url",
        "--emit",
        "--ocr",
        "--output",
        "--prefer-engine",
        "--plugin",
        "--plugin-dir",
      ],
      bool: ["--enhance", "--use-plugins"],
      aliases: { "-i": "--input", "-o": "--output" },
      hint: "Usage: spec2agent parse (--input <path> | --url <http(s)://...>) [--emit markdown|ir|openapi] [--ocr auto|force|off] [--output <dir>] [--prefer-engine <id>] [--enhance] [--use-plugins --plugin <id> --plugin-dir <dir>]",
    },
    "parse",
  );

  const inputPath = f.values.get("--input");
  const sourceUrl = f.values.get("--url");
  const emit = parseEnumFlag(f.values.get("--emit"), "--emit", VALID_EMITS, "ir");
  const ocrMode = parseEnumFlag(f.values.get("--ocr"), "--ocr", VALID_OCR_MODES, "auto");
  const outputDir = f.values.get("--output");
  const preferEngine = f.values.get("--prefer-engine");
  const enhance = f.bools.has("--enhance");
  const usePlugins = f.bools.has("--use-plugins");
  const pluginId = f.values.get("--plugin");
  const pluginDir = f.values.get("--plugin-dir");

  if ((pluginId !== undefined || pluginDir !== undefined) && !usePlugins) {
    assertPluginsEnabled(false, "parse --plugin/--plugin-dir");
  }
  if (usePlugins && (!pluginId || pluginId.trim().length === 0)) {
    throw new WireError(
      "INVALID_ARGUMENT",
      "--use-plugins requires an explicit non-empty --plugin <id> (auto-loading all plugins is disabled)",
      { hint: "Pass --use-plugins --plugin <id> [--plugin-dir <dir>]" },
    );
  }

  if (sourceUrl !== undefined && inputPath !== undefined) {
    throw new WireError("INVALID_ARGUMENT", "--input and --url are mutually exclusive");
  }
  if (sourceUrl === undefined && (!inputPath || inputPath.trim().length === 0)) {
    throw new WireError("INVALID_ARGUMENT", "Missing required --input <path> (or --url <http(s)://...>)", {
      hint: "Usage: spec2agent parse (--input <path> | --url <http(s)://...>) [--emit markdown|ir|openapi] [--prefer-engine <id>] [--enhance]",
    });
  }

  return {
    inputPath: inputPath ?? "",
    ...(sourceUrl !== undefined ? { sourceUrl } : {}),
    enhance,
    emit,
    ocrMode,
    ...(outputDir !== undefined ? { outputDir } : {}),
    ...(preferEngine !== undefined ? { preferEngine } : {}),
    usePlugins,
    ...(pluginId !== undefined ? { pluginId } : {}),
    ...(pluginDir !== undefined ? { pluginDir } : {}),
  };
}

function buildParsePayload(result: ParsePipelineResult): Record<string, unknown> {
  return {
    inputPath: result.inputPath,
    format: result.format,
    engineId: result.engineId,
    emit: result.emit,
    spans: result.spans,
    writtenFiles: result.writtenFiles,
    ...(result.enhanced ? { enhanced: true } : {}),
    document: result.document,
    markdown: result.markdown,
    ...(result.apiSpec !== undefined ? { apiSpec: result.apiSpec } : {}),
  };
}

function renderParseText(data: Record<string, unknown>): string {
  const emit = data.emit as ParseEmitFormat;
  if (emit === "markdown" && typeof data.markdown === "string") {
    return data.markdown;
  }
  const doc = data.document as ParsePipelineResult["document"];
  const lines = [
    `Parsed: ${path.basename(String(data.inputPath))} (${String(data.format)}) via ${String(data.engineId)}`,
    `DocID: ${doc.docId} | Classification: ${doc.classification} | Sections: ${doc.sections.length}`,
  ];
  if (doc.pages) {
    const ocrPages = doc.pages.filter((p) => p.ocrApplied).map((p) => p.pageNumber);
    lines.push(
      `Pages: ${doc.pages.length} | ClassifyLatencyMs: ${doc.classifyLatencyMs ?? 0}ms | OCR pages: ${ocrPages.length > 0 ? ocrPages.join(",") : "none"}`,
    );
  }
  const written = data.writtenFiles as string[];
  if (written.length > 0) {
    lines.push(`Written: ${written.join(", ")}`);
  }
  return lines.join("\n");
}

function renderParseNdjson(data: Record<string, unknown>): readonly NdjsonRecord[] {
  const spans = (data.spans ?? []) as ParsePipelineResult["spans"];
  const doc = data.document as ParsePipelineResult["document"];
  const records: NdjsonRecord[] = [];

  for (const span of spans) {
    records.push({
      type: "progress",
      payload: {
        stage: span.stage,
        durationMs: span.durationMs,
        ...(span.detail ? { detail: span.detail } : {}),
      },
    });
  }

  if (doc.pages && doc.pages.length > 0) {
    for (const page of doc.pages) {
      records.push({ type: "item", payload: { kind: "page", ...page } });
    }
  } else {
    for (const section of doc.sections) {
      records.push({ type: "item", payload: { kind: "section", ...section } });
    }
  }

  records.push({
    type: "summary",
    payload: {
      docId: doc.docId,
      format: doc.sourceFormat,
      engineId: data.engineId,
      emit: data.emit,
      sections: doc.sections.length,
      writtenFiles: data.writtenFiles,
    },
  });

  return records;
}

export const parseCommand: CommandDefinition<Record<string, unknown>> = {
  name: "parse",
  description: "Parse core and extended documents/URLs into canonical DocumentIR, Markdown, or OpenAPI",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 1-2 (C04/C10)",
  handler: async (ctx: CommandContext) => {
    const parsed = parseParseArgs(ctx.argv);
    const workdir = ctx.workdir ?? process.cwd();
    const safeInputPath = parsed.sourceUrl ? "" : ctx.assertPathWithinWorkdir(parsed.inputPath);
    const safeOutDir =
      parsed.outputDir !== undefined
        ? ctx.assertPathWithinWorkdir(parsed.outputDir)
        : undefined;

    const registry = createDefaultParserRegistry();
    let loadedPluginEngineId: string | undefined;
    if (parsed.usePlugins) {
      const pluginRegistry = new InputPluginRegistry();
      const targetDir = parsed.pluginDir ?? path.join(workdir, ".spec2agent/plugins");
      const loaded = await pluginRegistry.loadFromDirectory({
        pluginDir: targetDir,
        workdir,
        usePlugins: true,
        pluginIds: [parsed.pluginId!],
        parserRegistry: registry,
      });
      loadedPluginEngineId = loaded[0]?.strategy?.id ?? parsed.pluginId;
    }
    const result = await runParsePipeline(
      {
        inputPath: safeInputPath,
        workdir,
        emit: parsed.emit,
        ocrMode: parsed.ocrMode,
        enhance: parsed.enhance,
        ...(parsed.sourceUrl !== undefined ? { sourceUrl: parsed.sourceUrl } : {}),
        ...(safeOutDir !== undefined ? { outputDir: safeOutDir } : {}),
        ...(parsed.preferEngine !== undefined
          ? { preferEngine: parsed.preferEngine }
          : loadedPluginEngineId !== undefined
            ? { preferEngine: loadedPluginEngineId }
            : {}),
        ...(ctx.emitStage !== undefined ? { onStage: ctx.emitStage } : {}),
      },
      registry,
    );

    const payload = buildParsePayload(result);
    return {
      data: payload,
      textRenderer: (d) => renderParseText(d),
      ndjsonRenderer: (d) => renderParseNdjson(d),
    };
  },
};

export function registerParseCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(parseCommand);
}
