import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import { AdaptiveChunkingStrategy } from "../../knowledge/chunker/adaptive-chunker.js";
import {
  createRagEngineDriver,
  type RagDriverKind,
} from "../../knowledge/driver/driver-factory.js";
import { loadQaDataset } from "../../knowledge/eval/dataset.js";
import { runRecallTest } from "../../knowledge/eval/recall-service.js";
import { LoopbackEmbeddingStrategy } from "../../knowledge/embedding/loopback-embedding-strategy.js";
import { NoopBm25EmbeddingStrategy } from "../../knowledge/embedding/noop-bm25-embedding-strategy.js";
import { loadStructuredOrTextInput } from "../../knowledge/exporter/export-rag-pipeline.js";
import {
  type ChunkType,
  type IngestResult,
  validateChunkTypesForDomain,
} from "../../knowledge/types.js";

interface IngestCliArgs {
  readonly sourcePath?: string;
  readonly domain: string;
  readonly chunkTypes?: readonly ChunkType[];
  readonly embeddingModelId?: string;
  readonly embeddingEndpoint?: string;
  readonly recallDataset?: string;
  readonly reparseDocId?: string;
  readonly driver: RagDriverKind;
  readonly dbPath?: string;
  readonly parentChild: boolean;
}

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

function parseIngestArgs(argv: readonly string[]): IngestCliArgs {
  let sourcePath: string | undefined;
  let domain = "api";
  let rawChunkTypes: string[] | undefined;
  let embeddingModelId: string | undefined;
  let recallDataset: string | undefined;
  let embeddingEndpoint = process.env.APIFORGE_EMBEDDING_URL?.trim();
  let reparseDocId: string | undefined;
  let driver: RagDriverKind = "auto";
  let dbPath: string | undefined;
  let parentChild = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--source" || token.startsWith("--source=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--source");
      sourcePath = value;
      i = nextIndex;
      continue;
    }
    if (token === "--domain" || token.startsWith("--domain=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--domain");
      domain = value;
      i = nextIndex;
      continue;
    }
    if (token === "--chunk-types" || token.startsWith("--chunk-types=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--chunk-types");
      rawChunkTypes = value
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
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
    if (token === "--reparse" || token.startsWith("--reparse=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--reparse");
      reparseDocId = value;
      i = nextIndex;
      continue;
    }
    if (token === "--driver" || token.startsWith("--driver=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--driver");
      if (value !== "auto" && value !== "weknora-lite" && value !== "local-sqlite") {
        throw new WireError("INVALID_ARGUMENT", `Unknown --driver '${value}'`);
      }
      driver = value;
      i = nextIndex;
      continue;
    }
    if (token === "--db" || token.startsWith("--db=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--db");
      dbPath = value;
      i = nextIndex;
      continue;
    }
    if (token === "--recall-dataset" || token.startsWith("--recall-dataset=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--recall-dataset");
      recallDataset = value;
      i = nextIndex;
      continue;
    }
    if (token === "--parent-child") {
      parentChild = true;
      continue;
    }
    throw new WireError("INVALID_ARGUMENT", `Unknown flag '${token}' for ingest`);
  }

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
    const workdir = ctx.workdir ?? process.cwd();
    const safeDbPath =
      parsed.dbPath !== undefined
        ? ctx.assertPathWithinWorkdir(parsed.dbPath)
        : undefined;

    const driver = createRagEngineDriver({
      driver: parsed.driver,
      workdir,
      ...(safeDbPath !== undefined ? { dbPath: safeDbPath } : {}),
    });

    const chunker = new AdaptiveChunkingStrategy();
    const embeddingStrategy =
      parsed.embeddingEndpoint && parsed.embeddingModelId
        ? new LoopbackEmbeddingStrategy({
            baseUrl: parsed.embeddingEndpoint,
            modelId: parsed.embeddingModelId,
          })
        : new NoopBm25EmbeddingStrategy(parsed.embeddingModelId);

    try {
      let res: IngestResult;
      if (parsed.reparseDocId) {
        res = await driver.reparse(parsed.reparseDocId, embeddingStrategy, chunker);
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
          embeddingStrategy,
          chunker,
        );
      }

      const payload: Record<string, unknown> = buildPayload(res);
      if (parsed.recallDataset) {
        // 建库后自动触发 F10 召回评测（只读）
        const records = loadQaDataset(ctx.assertPathWithinWorkdir(parsed.recallDataset));
        const report = await runRecallTest({
          driver,
          embedding: embeddingStrategy,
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
    } finally {
      await driver.close?.();
    }
  },
};

export function registerIngestCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(ingestCommand);
}
