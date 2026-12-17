import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  type ExportRagResult,
  type RagExportEmit,
  runExportRagPipeline,
} from "../../knowledge/exporter/export-rag-pipeline.js";
import type { ChunkingConfig } from "../../knowledge/types.js";

interface ExportRagCliArgs {
  readonly inputPath: string;
  readonly emit: RagExportEmit;
  readonly outputDir: string;
  readonly domain?: string;
  readonly embeddingModelId?: string;
  readonly embeddingEndpoint?: string;
  readonly previewChunks: boolean;
  readonly parentChild: boolean;
  readonly withRetrievalHints: boolean;
  readonly materializeChroma: boolean;
  readonly strategy?: ChunkingConfig["strategy"];
}

const VALID_EMITS = new Set<RagExportEmit>(["chroma", "jsonl", "both"]);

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

function parseExportRagArgs(argv: readonly string[]): ExportRagCliArgs {
  let inputPath: string | undefined;
  let emit: RagExportEmit = "both";
  let outputDir = "./rag-output";
  let domain: string | undefined;
  let embeddingModelId: string | undefined;
  let embeddingEndpoint = process.env.APIFORGE_EMBEDDING_URL?.trim();
  let previewChunks = false;
  let parentChild = false;
  let withRetrievalHints = false;
  let materializeChroma = false;
  let strategy: ChunkingConfig["strategy"] | undefined;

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
    if (token === "--emit" || token.startsWith("--emit=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--emit");
      if (!VALID_EMITS.has(value as RagExportEmit)) {
        throw new WireError(
          "INVALID_ARGUMENT",
          `Invalid --emit '${value}'. Expected chroma, jsonl, or both`,
        );
      }
      emit = value as RagExportEmit;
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
    if (token === "--domain" || token.startsWith("--domain=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--domain");
      domain = value;
      i = nextIndex;
      continue;
    }
    if (token === "--embedding" || token.startsWith("--embedding=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--embedding");
      embeddingModelId = value;
      i = nextIndex;
      continue;
    }
    if (token === "--embedding-url" || token.startsWith("--embedding-url=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--embedding-url");
      embeddingEndpoint = value;
      i = nextIndex;
      continue;
    }
    if (token === "--strategy" || token.startsWith("--strategy=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--strategy");
      strategy = value as ChunkingConfig["strategy"];
      i = nextIndex;
      continue;
    }
    if (token === "--preview-chunks") {
      previewChunks = true;
      continue;
    }
    if (token === "--parent-child") {
      parentChild = true;
      continue;
    }
    if (token === "--with-retrieval-hints") {
      withRetrievalHints = true;
      continue;
    }
    if (token === "--materialize-chroma") {
      materializeChroma = true;
      continue;
    }
    throw new WireError("INVALID_ARGUMENT", `Unknown flag '${token}' for export-rag`, {
      hint: "Usage: api-forge export-rag --input <path> [--emit chroma|jsonl|both] [--output <dir>] [--domain <domain>] [--strategy <tier>] [--parent-child] [--with-retrieval-hints] [--preview-chunks] [--materialize-chroma] [--embedding <id>] [--embedding-url <url>]",
    });
  }

  if (!inputPath || inputPath.trim().length === 0) {
    throw new WireError("INVALID_ARGUMENT", "Missing required --input <path>");
  }

  return {
    inputPath,
    emit,
    outputDir,
    ...(domain !== undefined ? { domain } : {}),
    ...(embeddingModelId !== undefined ? { embeddingModelId } : {}),
    ...(embeddingEndpoint ? { embeddingEndpoint } : {}),
    previewChunks,
    parentChild,
    withRetrievalHints,
    materializeChroma,
    ...(strategy !== undefined ? { strategy } : {}),
  };
}

function buildPayload(res: ExportRagResult): Record<string, unknown> {
  return {
    inputPath: res.inputPath,
    outputDir: res.outputDir,
    emit: res.emit,
    chunkCount: res.chunkCount,
    embeddingModelId: res.embeddingModelId,
    degraded: res.degraded,
    ...(res.degradedReason !== undefined ? { degradedReason: res.degradedReason } : {}),
    diagnostics: res.diagnostics,
    chunks: res.chunks,
    writtenFiles: res.writtenFiles,
  };
}

function renderText(data: Record<string, unknown>): string {
  const written = data.writtenFiles as string[];
  return [
    `Exported RAG (${String(data.emit)}): ${String(data.chunkCount)} chunks from ${path.basename(String(data.inputPath))}`,
    `Degraded: ${String(data.degraded)} | Written: ${written.join(", ")}`,
  ].join("\n");
}

function renderNdjson(data: Record<string, unknown>): readonly NdjsonRecord[] {
  const chunks = data.chunks as ExportRagResult["chunks"];
  const records: NdjsonRecord[] = [
    {
      type: "progress",
      payload: {
        stage: "chunk",
        ...(data.diagnostics as Record<string, unknown>),
      },
    },
  ];
  for (const chunk of chunks) {
    records.push({
      type: "item",
      payload: chunk as unknown as Record<string, unknown>,
    });
  }
  records.push({
    type: "summary",
    payload: {
      chunkCount: data.chunkCount,
      degraded: data.degraded,
      writtenFiles: data.writtenFiles,
    },
  });
  return records;
}

export const exportRagCommand: CommandDefinition<Record<string, unknown>> = {
  name: "export-rag",
  description: "Export chunked RAG knowledge bundles (ChromaDB / JSONL)",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 1 (C06)",
  handler: async (ctx: CommandContext) => {
    const parsed = parseExportRagArgs(ctx.argv);
    const workdir = ctx.workdir ?? process.cwd();
    const safeInput = ctx.assertPathWithinWorkdir(parsed.inputPath);
    const safeOutput = ctx.assertPathWithinWorkdir(parsed.outputDir);

    const res = await runExportRagPipeline({
      inputPath: safeInput,
      workdir,
      emit: parsed.emit,
      outputDir: safeOutput,
      ...(parsed.domain !== undefined ? { domain: parsed.domain } : {}),
      ...(parsed.embeddingModelId !== undefined
        ? { embeddingModelId: parsed.embeddingModelId }
        : {}),
      ...(parsed.embeddingEndpoint !== undefined
        ? { embeddingEndpoint: parsed.embeddingEndpoint }
        : {}),
      previewChunks: parsed.previewChunks,
      parentChild: parsed.parentChild,
      withRetrievalHints: parsed.withRetrievalHints,
      materializeChroma: parsed.materializeChroma,
      ...(parsed.strategy !== undefined ? { strategy: parsed.strategy } : {}),
    });

    return {
      data: buildPayload(res),
      textRenderer: renderText,
      ndjsonRenderer: renderNdjson,
    };
  },
};

export function registerExportRagCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(exportRagCommand);
}
