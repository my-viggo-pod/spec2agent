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
import { parseEnumFlag, parseFlags } from "./arg-utils.js";

interface ReadCodeCliArgs {
  readonly entryPath: string;
  readonly lang: CodeIntelLang;
  readonly emit: CodeIntelEmitFormat;
  readonly withCallGraph: boolean;
  readonly withMindmap: boolean;
  readonly outFile?: string;
  readonly outDir?: string;
}

const VALID_LANGS: readonly CodeIntelLang[] = ["ts", "js", "python", "go", "auto", "other"];
const VALID_EMITS: readonly CodeIntelEmitFormat[] = ["openapi", "md", "all"];

function parseReadCodeArgs(argv: readonly string[]): ReadCodeCliArgs {
  const f = parseFlags(
    argv,
    {
      value: ["--entry", "--lang", "--emit", "--out", "--out-dir"],
      bool: ["--with-call-graph", "--no-call-graph", "--with-mindmap"],
      hint: "Usage: api-forge read-code --entry <path> [--lang ts|js|python|go|auto|other] [--emit openapi|md|all] [--with-call-graph|--no-call-graph] [--with-mindmap] [--out <file>] [--out-dir <dir>]",
    },
    "read-code",
  );

  const entryPath = f.values.get("--entry");
  if (!entryPath || entryPath.trim().length === 0) {
    throw new WireError("INVALID_ARGUMENT", "Missing required --entry <path>", {
      hint: "Usage: api-forge read-code --entry src/main.ts --json",
    });
  }

  const rawLang = f.values.get("--lang");
  const normalizedLang = rawLang === "py" ? "python" : rawLang;
  const lang = parseEnumFlag(normalizedLang, "--lang", VALID_LANGS, "auto");
  const emit = parseEnumFlag(f.values.get("--emit"), "--emit", VALID_EMITS, "all");
  const withCallGraph =
    f.bools.has("--with-call-graph") &&
    argv.lastIndexOf("--with-call-graph") > argv.lastIndexOf("--no-call-graph");
  const withMindmap = f.bools.has("--with-mindmap");
  const outFile = f.values.get("--out");
  const outDir = f.values.get("--out-dir");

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
      ...(ctx.emitStage !== undefined ? { onStage: ctx.emitStage } : {}),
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
