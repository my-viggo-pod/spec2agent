import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import type { RagDriverKind } from "../../knowledge/driver/driver-factory.js";
import { loadQaDataset } from "../../knowledge/eval/dataset.js";
import { runRecallTest } from "../../knowledge/eval/recall-service.js";
import { loadStructuredOrTextInput } from "../../knowledge/exporter/export-rag-pipeline.js";
import {
  type ChunkType,
  type IngestResult,
  validateChunkTypesForDomain,
} from "../../knowledge/types.js";
import { parseCsvFlag, parseDriverKind, parseEnumFlag, parseFlags } from "./arg-utils.js";
import {
  type ChunkerKind,
  type EmbeddingEngineKind,
  withKnowledgeRuntime,
} from "./knowledge-factory.js";

interface IngestCliArgs {
  readonly sourcePath?: string;
  readonly domain: string;
  readonly chunkTypes?: readonly ChunkType[];
  readonly embeddingModelId?: string;
  readonly embeddingEndpoint?: string;
  readonly embeddingEngine: EmbeddingEngineKind;
  readonly chunker: ChunkerKind;
  readonly recallDataset?: string;
  readonly reparseDocId?: string;
  readonly driver: RagDriverKind;
  readonly dbPath?: string;
  readonly parentChild: boolean;
}

function parseIngestArgs(argv: readonly string[]): IngestCliArgs {
  const f = parseFlags(
    argv,
    {
      value: [
        "--source",
        "--domain",
        "--chunk-types",
        "--embedding",
        "--embedding-url",
        "--embedding-engine",
        "--chunker",
        "--reparse",
        "--driver",
        "--db",
        "--recall-dataset",
      ],
      bool: ["--parent-child"],
    },
    "ingest",
  );

  const sourcePath = f.values.get("--source");
  const domain = f.values.get("--domain") ?? "api";
  const rawChunkTypes = parseCsvFlag(f.values.get("--chunk-types"));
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
  const recallDataset = f.values.get("--recall-dataset");
  const reparseDocId = f.values.get("--reparse");
  const driver = parseDriverKind(f.values.get("--driver"));
  const dbPath = f.values.get("--db");
  const parentChild = f.bools.has("--parent-child");

  if (!reparseDocId && (!sourcePath || sourcePath.trim().length === 0)) {
    throw new WireError(
      "INVALID_ARGUMENT",
      "Missing required --source <path> (or --reparse <docId>)",
    );
  }

  const chunkTypes = rawChunkTypes
    ? validateChunkTypesForDomain(domain, rawChunkTypes)
    : undefined;

  return {
    ...(sourcePath !== undefined ? { sourcePath } : {}),
    domain,
    ...(chunkTypes !== undefined ? { chunkTypes } : {}),
    ...(embeddingModelId !== undefined ? { embeddingModelId } : {}),
    ...(embeddingEndpoint ? { embeddingEndpoint } : {}),
    embeddingEngine,
    chunker,
    ...(recallDataset !== undefined ? { recallDataset } : {}),
    ...(reparseDocId !== undefined ? { reparseDocId } : {}),
    driver,
    ...(dbPath !== undefined ? { dbPath } : {}),
    parentChild,
  };
}

function buildPayload(res: IngestResult): Record<string, unknown> {
  return {
    docId: res.docId,
    kbId: res.kbId,
    domain: res.domain,
    contentHash: res.contentHash,
    parseStatus: res.parseStatus,
    chunkCount: res.chunkCount,
    deduplicated: res.deduplicated,
    reparsed: res.reparsed,
    processConfig: res.processConfig,
    degraded: res.degraded,
    ...(res.degradedReason !== undefined ? { degradedReason: res.degradedReason } : {}),
  };
}

function renderNdjson(data: Record<string, unknown>): readonly NdjsonRecord[] {
  return [
    {
      type: "progress",
      payload: { stage: "ingest", docId: data.docId, parseStatus: data.parseStatus },
    },
    {
      type: "summary",
      payload: data,
    },
  ];
}

export const ingestCommand: CommandDefinition<Record<string, unknown>> = {
  name: "ingest",
  description: "Ingest parsed artifacts into domain-isolated local knowledge base",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 1 (C06)",
  handler: async (ctx: CommandContext) => {
    const parsed = parseIngestArgs(ctx.argv);

    return withKnowledgeRuntime(
      ctx,
      {
        driver: parsed.driver,
        embeddingEngine: parsed.embeddingEngine,
        chunker: parsed.chunker,
        ...(parsed.dbPath !== undefined ? { dbPath: parsed.dbPath } : {}),
        ...(parsed.embeddingModelId !== undefined
          ? { embeddingModelId: parsed.embeddingModelId }
          : {}),
        ...(parsed.embeddingEndpoint !== undefined
          ? { embeddingEndpoint: parsed.embeddingEndpoint }
          : {}),
      },
      async ({ driver, embedding, chunker }) => {
        let res: IngestResult;
        if (parsed.reparseDocId) {
          res = await driver.reparse(parsed.reparseDocId, embedding, chunker);
        } else {
          const safeSource = ctx.assertPathWithinWorkdir(parsed.sourcePath!);
          const rawContent = await loadStructuredOrTextInput(safeSource);
          res = await driver.ingest(
            {
              sourcePath: safeSource,
              domain: parsed.domain,
              rawContent,
              processConfig: {
                ...(parsed.chunkTypes ? { chunkTypes: parsed.chunkTypes } : {}),
                parentChild: parsed.parentChild,
                withRetrievalHints: true,
                ...(parsed.embeddingModelId
                  ? { embeddingModelId: parsed.embeddingModelId }
                  : {}),
              },
            },
            embedding,
            chunker,
          );
        }

        const payload: Record<string, unknown> = buildPayload(res);
        if (parsed.recallDataset) {
          // 建库后自动触发 F10 召回评测（只读）
          const records = loadQaDataset(ctx.assertPathWithinWorkdir(parsed.recallDataset));
          const report = await runRecallTest({
            driver,
            embedding,
            chunker,
            domain: parsed.domain,
            dataset: records,
          });
          payload.recallTest = {
            totalQueries: report.totalQueries,
            metrics: report.metrics,
            missed: report.missed.length,
          };
        }
        return {
          data: payload,
          textRenderer: (d) =>
            `Ingested ${String(d.docId)} (domain=${String(d.domain)}, status=${String(d.parseStatus)}, chunks=${String(d.chunkCount)}, dedup=${String(d.deduplicated)}, degraded=${String(d.degraded)})`,
          ndjsonRenderer: renderNdjson,
        };
      },
    );
  },
};

export function registerIngestCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(ingestCommand);
}
