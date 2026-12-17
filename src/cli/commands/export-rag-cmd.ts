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
import { parseEnumFlag, parseFlags } from "./arg-utils.js";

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

const VALID_EMITS: readonly RagExportEmit[] = ["chroma", "jsonl", "both"];

function parseExportRagArgs(argv: readonly string[]): ExportRagCliArgs {
  const f = parseFlags(
    argv,
    {
      value: [
        "--input",
        "--emit",
        "--output",
        "--domain",
        "--embedding",
        "--embedding-url",
        "--strategy",
      ],
      bool: [
        "--preview-chunks",
        "--parent-child",
        "--with-retrieval-hints",
        "--materialize-chroma",
      ],
      aliases: { "-i": "--input", "-o": "--output" },
      hint: "Usage: api-forge export-rag --input <path> [--emit chroma|jsonl|both] [--output <dir>] [--domain <domain>] [--strategy <tier>] [--parent-child] [--with-retrieval-hints] [--preview-chunks] [--materialize-chroma] [--embedding <id>] [--embedding-url <url>]",
    },
    "export-rag",
  );

  const inputPath = f.values.get("--input");
  if (!inputPath || inputPath.trim().length === 0) {
    throw new WireError("INVALID_ARGUMENT", "Missing required --input <path>");
  }

  const emit = parseEnumFlag(f.values.get("--emit"), "--emit", VALID_EMITS, "both");
  const outputDir = f.values.get("--output") ?? "./rag-output";
  const domain = f.values.get("--domain");
  const embeddingModelId = f.values.get("--embedding");
  const embeddingEndpoint =
    f.values.get("--embedding-url") ?? process.env.APIFORGE_EMBEDDING_URL?.trim();
  const strategy = f.values.get("--strategy") as ChunkingConfig["strategy"] | undefined;

  return {
    inputPath,
    emit,
    outputDir,
    ...(domain !== undefined ? { domain } : {}),
    ...(embeddingModelId !== undefined ? { embeddingModelId } : {}),
    ...(embeddingEndpoint ? { embeddingEndpoint } : {}),
    previewChunks: f.bools.has("--preview-chunks"),
    parentChild: f.bools.has("--parent-child"),
    withRetrievalHints: f.bools.has("--with-retrieval-hints"),
    materializeChroma: f.bools.has("--materialize-chroma"),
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
