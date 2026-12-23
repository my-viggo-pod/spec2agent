import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import type { RagDriverKind } from "../../knowledge/driver/driver-factory.js";
import {
  InMemoryBm25RetrievalStrategy,
  PlannedRetrievalStrategy,
  runKbQuery,
  WeightedRrfRetrievalStrategy,
  type KbQueryPayload,
} from "../../knowledge/retrieval/index.js";
import {
  parseCsvFlag,
  parseDriverKind,
  parseEnumFlag,
  parseFlags,
  parseIntFlag,
} from "./arg-utils.js";
import { type EmbeddingEngineKind, withKnowledgeRuntime } from "./knowledge-factory.js";

type RetrievalKind = "rrf" | "planned" | "bm25-memory";

interface KbQueryArgs {
  readonly q: string;
  readonly domain: string;
  readonly chunkTypes?: readonly string[];
  readonly topK?: number;
  readonly driver: RagDriverKind;
  readonly dbPath?: string;
  readonly embeddingModelId?: string;
  readonly embeddingEndpoint?: string;
  readonly embeddingEngine: EmbeddingEngineKind;
  readonly retrieval: RetrievalKind;
}

export function parseKbQueryArgs(argv: readonly string[]): KbQueryArgs {
  const f = parseFlags(
    argv,
    {
      value: [
        "--q",
        "--domain",
        "--chunk-types",
        "--top-k",
        "--driver",
        "--db",
        "--embedding",
        "--embedding-url",
        "--embedding-engine",
        "--retrieval",
      ],
    },
    "kb query",
  );

  const q = f.values.get("--q");
  if (q === undefined || q.trim().length === 0) {
    throw new WireError("INVALID_ARGUMENT", "Missing required --q <query>");
  }
  const domain = f.values.get("--domain") ?? "api";
  const chunkTypes = parseCsvFlag(f.values.get("--chunk-types"));
  const topK = parseIntFlag(f.values.get("--top-k"), "--top-k");
  const driver = parseDriverKind(f.values.get("--driver"));
  const dbPath = f.values.get("--db");
  const embeddingModelId = f.values.get("--embedding");
  const embeddingEndpoint =
    f.values.get("--embedding-url") ?? process.env.SPEC2AGENT_EMBEDDING_URL?.trim();
  const embeddingEngine = parseEnumFlag<EmbeddingEngineKind>(
    f.values.get("--embedding-engine"),
    "--embedding-engine",
    ["auto", "noop", "loopback", "local-onnx"],
    "auto",
  );
  const retrieval = parseEnumFlag<RetrievalKind>(
    f.values.get("--retrieval"),
    "--retrieval",
    ["rrf", "planned", "bm25-memory"],
    "rrf",
  );

  return {
    q,
    domain,
    ...(chunkTypes ? { chunkTypes } : {}),
    ...(topK !== undefined ? { topK } : {}),
    driver,
    ...(dbPath ? { dbPath } : {}),
    ...(embeddingModelId ? { embeddingModelId } : {}),
    ...(embeddingEndpoint ? { embeddingEndpoint } : {}),
    embeddingEngine,
    retrieval,
  };
}

export const kbQueryCommand: CommandDefinition<KbQueryPayload> = {
  name: "kb query",
  description: "Query the local knowledge base (weighted RRF with BM25 fallback)",
  implemented: true,
  mutatingOrIo: false,
  wave: "Wave 2 (C08)",
  handler: async (ctx: CommandContext) => {
    const parsed = parseKbQueryArgs(ctx.argv);
    return withKnowledgeRuntime(
      ctx,
      {
        driver: parsed.driver,
        embeddingEngine: parsed.embeddingEngine,
        ...(parsed.dbPath !== undefined ? { dbPath: parsed.dbPath } : {}),
        ...(parsed.embeddingModelId !== undefined
          ? { embeddingModelId: parsed.embeddingModelId }
          : {}),
        ...(parsed.embeddingEndpoint !== undefined
          ? { embeddingEndpoint: parsed.embeddingEndpoint }
          : {}),
      },
      async ({ driver, embedding }) => {
        const strategy =
          parsed.retrieval === "planned"
            ? new PlannedRetrievalStrategy(parsed.q)
            : parsed.retrieval === "bm25-memory"
              ? new InMemoryBm25RetrievalStrategy(parsed.q)
              : new WeightedRrfRetrievalStrategy();
        const payload = await runKbQuery({
          driver,
          embedding,
          strategy,
          query: parsed.q,
          domain: parsed.domain,
          ...(parsed.chunkTypes ? { chunkTypes: parsed.chunkTypes } : {}),
          ...(parsed.topK !== undefined ? { topK: parsed.topK } : {}),
        });
        return {
          data: payload,
          textRenderer: (d) =>
            `${d.hits.length} hit(s) for ${d.queryId} (degraded=${String(d.degraded)})\n` +
            d.hits
              .map(
                (h, i) =>
                  `${i + 1}. [${h.chunkType}] ${h.citation.source}#${h.citation.ref} score=${h.score.toFixed(4)}`,
              )
              .join("\n"),
          ndjsonRenderer: (d): readonly NdjsonRecord[] => [
            ...d.hits.map(
              (h): NdjsonRecord => ({
                type: "item",
                payload: h as unknown as Record<string, unknown>,
              }),
            ),
            {
              type: "summary" as const,
              payload: { queryId: d.queryId, hitCount: d.hits.length, degraded: d.degraded },
            },
          ],
        };
      },
    );
  },
};

export function registerKbQueryCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(kbQueryCommand);
}
