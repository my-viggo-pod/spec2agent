import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import { runReadCodePipeline } from "../../ingestion/code-intel/read-code-pipeline.js";
import type {
  CodeIntelEmitFormat,
  CodeIntelLang,
  ReadCodeResult,
} from "../../ingestion/code-intel/types.js";

interface ReadCodeCliArgs {
  readonly entryPath: string;
  readonly lang: CodeIntelLang;
  readonly emit: CodeIntelEmitFormat;
  readonly withCallGraph: boolean;
  readonly withMindmap: boolean;
  readonly outFile?: string;
  readonly outDir?: string;
}

const VALID_LANGS = new Set<CodeIntelLang>(["ts", "js", "python", "go", "auto", "other"]);
const VALID_EMITS = new Set<CodeIntelEmitFormat>(["openapi", "md", "all"]);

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

function parseReadCodeArgs(argv: readonly string[]): ReadCodeCliArgs {
  let entryPath: string | undefined;
  let lang: CodeIntelLang = "auto";
  let emit: CodeIntelEmitFormat = "all";
  let withCallGraph = false;
  let withMindmap = false;
  let outFile: string | undefined;
  let outDir: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--entry" || token.startsWith("--entry=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--entry");
      entryPath = value;
      i = nextIndex;
      continue;
    }
    if (token === "--lang" || token.startsWith("--lang=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--lang");
      const normalized = value === "py" ? "python" : value;
      if (!VALID_LANGS.has(normalized as CodeIntelLang)) {
        throw new WireError(
          "INVALID_ARGUMENT",
          `Invalid --lang '${value}'. Expected ts, js, python, go, auto, or other`,
        );
      }
      lang = normalized as CodeIntelLang;
      i = nextIndex;
      continue;
    }
    if (token === "--emit" || token.startsWith("--emit=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--emit");
      if (!VALID_EMITS.has(value as CodeIntelEmitFormat)) {
        throw new WireError(
          "INVALID_ARGUMENT",
          `Invalid --emit '${value}'. Expected openapi, md, or all`,
        );
      }
      emit = value as CodeIntelEmitFormat;
      i = nextIndex;
      continue;
    }
    if (token === "--with-call-graph") {
      withCallGraph = true;
      continue;
    }
    if (token === "--no-call-graph") {
      withCallGraph = false;
      continue;
    }
    if (token === "--with-mindmap") {
      withMindmap = true;
      continue;
    }
    if (token === "--out" || token.startsWith("--out=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--out");
      outFile = value;
      i = nextIndex;
      continue;
    }
    if (token === "--out-dir" || token.startsWith("--out-dir=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--out-dir");
      outDir = value;
      i = nextIndex;
      continue;
    }
    throw new WireError("INVALID_ARGUMENT", `Unknown flag '${token}' for read-code`, {
      hint: "Usage: api-forge read-code --entry <path> [--lang ts|js|python|go|auto|other] [--emit openapi|md|all] [--with-call-graph|--no-call-graph] [--with-mindmap] [--out <file>] [--out-dir <dir>]",
    });
  }

  if (!entryPath || entryPath.trim().length === 0) {
    throw new WireError("INVALID_ARGUMENT", "Missing required --entry <path>", {
      hint: "Usage: api-forge read-code --entry src/main.ts --json",
    });
  }

  return {
    entryPath,
    lang,
    emit,
    withCallGraph,
    withMindmap,
    ...(outFile !== undefined ? { outFile } : {}),
    ...(outDir !== undefined ? { outDir } : {}),
  };
}

function buildPayload(res: ReadCodeResult): Record<string, unknown> {
  return {
    entryPath: res.entryPath,
    lang: res.lang,
    emit: res.emit,
    degraded: res.degraded,
    ...(res.degradedReason !== undefined ? { degradedReason: res.degradedReason } : {}),
    astSummary: res.astSummary,
    apiSpec: res.apiSpec,
    markdown: res.markdown,
    ...(res.callGraph !== undefined ? { callGraph: res.callGraph } : {}),
    ...(res.mindmap !== undefined ? { mindmap: res.mindmap } : {}),
    writtenFiles: res.writtenFiles,
  };
}

function renderReadCodeText(data: Record<string, unknown>): string {
  if (data.emit === "md" && typeof data.markdown === "string") {
    return data.markdown;
  }
  const summary = data.astSummary as ReadCodeResult["astSummary"];
  const written = data.writtenFiles as string[];
  return [
    `Analyzed: ${path.basename(String(data.entryPath))} (${String(data.lang)})`,
    `Files: ${summary.filesScanned} | Symbols: ${summary.symbolCount} | Routes: ${summary.routeCount} | Degraded: ${String(data.degraded)}`,
    ...(written.length > 0 ? [`Written: ${written.join(", ")}`] : []),
  ].join("\n");
}

function renderReadCodeNdjson(data: Record<string, unknown>): readonly NdjsonRecord[] {
  const apiSpec = data.apiSpec as ReadCodeResult["apiSpec"];
  const records: NdjsonRecord[] = [
    {
      type: "progress",
      payload: {
        stage: "ast",
        ...(data.astSummary as Record<string, unknown>),
      },
    },
    {
      type: "progress",
      payload: {
        stage: "graph",
        degraded: data.degraded,
      },
    },
  ];

  for (const [apiPath, item] of Object.entries(apiSpec.paths)) {
    records.push({
      type: "item",
      payload: { path: apiPath, operations: Object.keys(item) },
    });
  }

  records.push({
    type: "summary",
    payload: {
      entryPath: data.entryPath,
      degraded: data.degraded,
      writtenFiles: data.writtenFiles,
      routeCount: Object.keys(apiSpec.paths).length,
    },
  });

  return records;
}

export const readCodeCommand: CommandDefinition<Record<string, unknown>> = {
  name: "read-code",
  description: "Analyze TS/JS/Python/Go or graph-fallback codebase via AST and graph fusion into ApiSpecIR/CallGraphIR",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 1-2 (C05/C11)",
  handler: async (ctx: CommandContext) => {
    const parsed = parseReadCodeArgs(ctx.argv);
    const workdir = ctx.workdir ?? process.cwd();
    const safeEntry = ctx.assertPathWithinWorkdir(parsed.entryPath);
    const safeOutFile =
      parsed.outFile !== undefined
        ? ctx.assertPathWithinWorkdir(parsed.outFile)
        : undefined;
    const safeOutDir =
      parsed.outDir !== undefined
        ? ctx.assertPathWithinWorkdir(parsed.outDir)
        : undefined;

    const result = await runReadCodePipeline({
      entryPath: safeEntry,
      workdir,
      lang: parsed.lang,
      emit: parsed.emit,
      withCallGraph: parsed.withCallGraph,
      withMindmap: parsed.withMindmap,
      ...(safeOutFile !== undefined ? { outFile: safeOutFile } : {}),
      ...(safeOutDir !== undefined ? { outDir: safeOutDir } : {}),
    });

    const payload = buildPayload(result);
    return {
      data: payload,
      textRenderer: (d) => renderReadCodeText(d),
      ndjsonRenderer: (d) => renderReadCodeNdjson(d),
    };
  },
};

export function registerReadCodeCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(readCodeCommand);
}
