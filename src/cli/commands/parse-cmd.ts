import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  createDefaultParserRegistry,
  runParsePipeline,
} from "../../ingestion/doc-parser/parse-pipeline.js";
import type {
  OcrMode,
  ParseEmitFormat,
  ParsePipelineResult,
} from "../../ingestion/doc-parser/types.js";

interface ParseCliArgs {
  readonly inputPath: string;
  readonly sourceUrl?: string;
  readonly enhance: boolean;
  readonly emit: ParseEmitFormat;
  readonly ocrMode: OcrMode;
  readonly outputDir?: string;
  readonly preferEngine?: string;
}

const VALID_EMITS = new Set<ParseEmitFormat>(["markdown", "ir", "openapi"]);
const VALID_OCR_MODES = new Set<OcrMode>(["auto", "force", "off"]);

function readFlagValue(
  argv: readonly string[],
  index: number,
  flag: string,
): { value: string; nextIndex: number } {
  const token = argv[index]!;
  const eqIdx = token.indexOf("=");
  if (eqIdx > 0) {
    return { value: token.slice(eqIdx + 1), nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) {
    throw new WireError("INVALID_ARGUMENT", `Flag '${flag}' requires a value`);
  }
  return { value: next, nextIndex: index + 1 };
}

function parseParseArgs(argv: readonly string[]): ParseCliArgs {
  let inputPath: string | undefined;
  let emit: ParseEmitFormat = "ir";
  let ocrMode: OcrMode = "auto";
  let outputDir: string | undefined;
  let preferEngine: string | undefined;
  let sourceUrl: string | undefined;
  let enhance = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--input" || token === "-i" || token.startsWith("--input=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--input");
      inputPath = value;
      i = nextIndex;
      continue;
    }
    if (token.startsWith("-i") && token.length > 2) {
      inputPath = token.slice(2);
      continue;
    }
    if (token === "--url" || token.startsWith("--url=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--url");
      sourceUrl = value;
      i = nextIndex;
      continue;
    }
    if (token === "--enhance") {
      enhance = true;
      continue;
    }
    if (token === "--emit" || token.startsWith("--emit=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--emit");
      if (!VALID_EMITS.has(value as ParseEmitFormat)) {
        throw new WireError(
          "INVALID_ARGUMENT",
          `Invalid --emit '${value}'. Expected markdown, ir, or openapi`,
        );
      }
      emit = value as ParseEmitFormat;
      i = nextIndex;
      continue;
    }
    if (token === "--ocr" || token.startsWith("--ocr=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--ocr");
      if (!VALID_OCR_MODES.has(value as OcrMode)) {
        throw new WireError(
          "INVALID_ARGUMENT",
          `Invalid --ocr '${value}'. Expected auto, force, or off`,
        );
      }
      ocrMode = value as OcrMode;
      i = nextIndex;
      continue;
    }
    if (token === "--output" || token === "-o" || token.startsWith("--output=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--output");
      outputDir = value;
      i = nextIndex;
      continue;
    }
    if (token.startsWith("-o") && token.length > 2) {
      outputDir = token.slice(2);
      continue;
    }
    if (token === "--prefer-engine" || token.startsWith("--prefer-engine=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--prefer-engine");
      preferEngine = value;
      i = nextIndex;
      continue;
    }
    throw new WireError("INVALID_ARGUMENT", `Unknown flag '${token}' for parse`, {
      hint: "Usage: api-forge parse (--input <path> | --url <http(s)://...>) [--emit markdown|ir|openapi] [--ocr auto|force|off] [--output <dir>] [--prefer-engine <id>] [--enhance]",
    });
  }

  if (sourceUrl !== undefined && inputPath !== undefined) {
    throw new WireError("INVALID_ARGUMENT", "--input and --url are mutually exclusive");
  }
  if (sourceUrl === undefined && (!inputPath || inputPath.trim().length === 0)) {
    throw new WireError("INVALID_ARGUMENT", "Missing required --input <path> (or --url <http(s)://...>)", {
      hint: "Usage: api-forge parse (--input <path> | --url <http(s)://...>) [--emit markdown|ir|openapi] [--prefer-engine <id>] [--enhance]",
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
          : {}),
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
