import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import { assertPluginsEnabled, validateStoreId } from "../../core/plugin-guard.js";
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
import {
  CANONICAL_OUTPUT_ENGINES,
  OutputDriverRegistry,
  type VectorOutputEngine,
} from "../../knowledge/exporter/output-plugins/engine-factory.js";
import {
  DifyOutputPlugin,
  RagflowOutputPlugin,
  StaticSitePublishPlugin,
} from "../../knowledge/exporter/output-plugins/target-plugins.js";
import type { ChunkingConfig } from "../../knowledge/types.js";
import { parseEnumFlag, parseFlags } from "./arg-utils.js";
import {
  type ChunkerKind,
  type EmbeddingEngineKind,
  resolveChunkingStrategy,
  resolveEmbeddingStrategy,
} from "./knowledge-factory.js";

interface ExportRagCliArgs {
  readonly inputPath: string;
  readonly emit: RagExportEmit;
  readonly outputDir: string;
  readonly domain?: string;
  readonly embeddingModelId?: string;
  readonly embeddingEndpoint?: string;
  readonly embeddingEngine: EmbeddingEngineKind;
  readonly chunker: ChunkerKind;
  readonly previewChunks: boolean;
  readonly parentChild: boolean;
  readonly withRetrievalHints: boolean;
  readonly materializeChroma: boolean;
  readonly strategy?: ChunkingConfig["strategy"];
  readonly usePlugins: boolean;
  readonly targetEngine?: VectorOutputEngine;
  readonly storeId: string;
  readonly targetPlugin?: "dify" | "ragflow" | "static-site";
  readonly targetUrl?: string;
  readonly targetToken?: string;
  readonly datasetId?: string;
}

const VALID_EMITS: readonly RagExportEmit[] = ["chroma", "jsonl", "both"];
const VALID_STRATEGIES: readonly NonNullable<ChunkingConfig["strategy"]>[] = [
  "auto",
  "endpoint",
  "model",
  "heading",
  "function",
  "recursive",
  "legacy",
  "parent_child",
];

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
        "--embedding-engine",
        "--chunker",
        "--strategy",
        "--target-engine",
        "--store-id",
        "--target-plugin",
        "--target-url",
        "--target-token",
        "--dataset-id",
      ],
      bool: [
        "--preview-chunks",
        "--parent-child",
        "--with-retrieval-hints",
        "--materialize-chroma",
        "--use-plugins",
      ],
      aliases: { "-i": "--input", "-o": "--output" },
      hint: "Usage: spec2agent export-rag --input <path> [--emit chroma|jsonl|both] [--output <dir>] [--domain <domain>] [--strategy <tier>] [--chunker adaptive|module] [--embedding-engine auto|noop|loopback|local-onnx] [--use-plugins --target-engine <engine>|--target-plugin dify|ragflow|static-site] [--parent-child] [--with-retrieval-hints] [--preview-chunks] [--materialize-chroma]",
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
    f.values.get("--embedding-url") ?? process.env.SPEC2AGENT_EMBEDDING_URL?.trim();
  const embeddingEngine = parseEnumFlag<EmbeddingEngineKind>(
    f.values.get("--embedding-engine"),
    "--embedding-engine",
    ["auto", "noop", "loopback", "local-onnx"],
    "auto",
  );
  const chunker = parseEnumFlag<ChunkerKind>(
    f.values.get("--chunker"),
    "--chunker",
    ["adaptive", "module"],
    "adaptive",
  );
  const rawStrategy = f.values.get("--strategy");
  const strategy =
    rawStrategy !== undefined
      ? parseEnumFlag<NonNullable<ChunkingConfig["strategy"]>>(
          rawStrategy,
          "--strategy",
          VALID_STRATEGIES,
          "auto",
        )
      : undefined;
  const usePlugins = f.bools.has("--use-plugins");
  const rawTargetEngine = f.values.get("--target-engine");
  const rawTargetPlugin = f.values.get("--target-plugin");
  if ((rawTargetEngine !== undefined || rawTargetPlugin !== undefined) && !usePlugins) {
    assertPluginsEnabled(false, "export-rag --target-engine/--target-plugin");
  }
  const targetEngine =
    rawTargetEngine !== undefined
      ? parseEnumFlag<VectorOutputEngine>(
          rawTargetEngine,
          "--target-engine",
          CANONICAL_OUTPUT_ENGINES,
          "sqlite",
        )
      : undefined;
  const targetPlugin =
    rawTargetPlugin !== undefined
      ? parseEnumFlag<"dify" | "ragflow" | "static-site">(
          rawTargetPlugin,
          "--target-plugin",
          ["dify", "ragflow", "static-site"],
          "static-site",
        )
      : undefined;
  const rawStoreId = f.values.get("--store-id");
  const storeId = validateStoreId(rawStoreId ?? "default");
  const targetUrl = f.values.get("--target-url");
  const targetToken =
    f.values.get("--target-token") ?? process.env.SPEC2AGENT_TARGET_TOKEN?.trim() ?? undefined;
  const datasetId = f.values.get("--dataset-id");

  // 写盘前前置校验目标插件必填参数，避免失败后遗留半成品目录
  if ((targetPlugin === "dify" || targetPlugin === "ragflow") && (!targetUrl || !datasetId)) {
    throw new WireError(
      "INVALID_ARGUMENT",
      `--target-plugin ${targetPlugin} requires --target-url <url> and --dataset-id <id>`,
    );
  }

  return {
    inputPath,
    emit,
    outputDir,
    ...(domain !== undefined ? { domain } : {}),
    ...(embeddingModelId !== undefined ? { embeddingModelId } : {}),
    ...(embeddingEndpoint ? { embeddingEndpoint } : {}),
    embeddingEngine,
    chunker,
    previewChunks: f.bools.has("--preview-chunks"),
    parentChild: f.bools.has("--parent-child"),
    withRetrievalHints: f.bools.has("--with-retrieval-hints"),
    materializeChroma: f.bools.has("--materialize-chroma"),
    ...(strategy !== undefined ? { strategy } : {}),
    usePlugins,
    ...(targetEngine !== undefined ? { targetEngine } : {}),
    storeId,
    ...(targetPlugin !== undefined ? { targetPlugin } : {}),
    ...(targetUrl !== undefined ? { targetUrl } : {}),
    ...(targetToken !== undefined ? { targetToken } : {}),
    ...(datasetId !== undefined ? { datasetId } : {}),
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
      ...(parsed.chunker !== "adaptive"
        ? { chunker: resolveChunkingStrategy(parsed.chunker) }
        : {}),
      ...(parsed.embeddingEngine !== "auto"
        ? {
            embeddingStrategy: resolveEmbeddingStrategy({
              embeddingEngine: parsed.embeddingEngine,
              ...(parsed.embeddingModelId ? { embeddingModelId: parsed.embeddingModelId } : {}),
              ...(parsed.embeddingEndpoint ? { embeddingEndpoint: parsed.embeddingEndpoint } : {}),
            }),
          }
        : {}),
      previewChunks: parsed.previewChunks,
      parentChild: parsed.parentChild,
      withRetrievalHints: parsed.withRetrievalHints,
      materializeChroma: parsed.materializeChroma,
      ...(parsed.strategy !== undefined ? { strategy: parsed.strategy } : {}),
    });

    const payload = buildPayload(res);
    const writtenFiles = [...res.writtenFiles];

    if (parsed.targetEngine) {
      const driverReg = new OutputDriverRegistry();
      const engineOut = await driverReg.executeWrite(parsed.targetEngine, {
        storeId: parsed.storeId,
        workdir,
        outputDir: safeOutput,
        chunks: res.chunks,
        embeddingResult: res.embeddingResult,
        usePlugins: parsed.usePlugins,
      });
      writtenFiles.push(engineOut.writtenPath);
      payload.targetEngineResult = engineOut;
    }

    if (parsed.targetPlugin === "static-site") {
      const siteOut = await new StaticSitePublishPlugin().publish({
        title: path.basename(safeInput),
        outputDir: path.join(safeOutput, "site"),
        workdir,
        chunks: res.chunks,
        usePlugins: parsed.usePlugins,
      });
      writtenFiles.push(siteOut.indexPath, siteOut.manifestPath);
      payload.targetPluginResult = siteOut;
    } else if (parsed.targetPlugin === "dify" || parsed.targetPlugin === "ragflow") {
      const plugin =
        parsed.targetPlugin === "dify" ? new DifyOutputPlugin() : new RagflowOutputPlugin();
      payload.targetPluginResult = await plugin.push({
        baseUrl: parsed.targetUrl!,
        datasetId: parsed.datasetId!,
        documentName: path.basename(safeInput),
        chunks: res.chunks,
        usePlugins: parsed.usePlugins,
        ...(parsed.targetToken ? { apiToken: parsed.targetToken } : {}),
      });
    }

    payload.writtenFiles = writtenFiles;

    return {
      data: payload,
      textRenderer: renderText,
      ndjsonRenderer: renderNdjson,
    };
  },
};

export function registerExportRagCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(exportRagCommand);
}
