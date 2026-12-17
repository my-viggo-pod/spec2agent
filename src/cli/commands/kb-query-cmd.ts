import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  createRagEngineDriver,
  type RagDriverKind,
} from "../../knowledge/driver/driver-factory.js";
import { LoopbackEmbeddingStrategy } from "../../knowledge/embedding/loopback-embedding-strategy.js";
import { NoopBm25EmbeddingStrategy } from "../../knowledge/embedding/noop-bm25-embedding-strategy.js";
import { runKbQuery, type KbQueryPayload } from "../../knowledge/retrieval/query-service.js";

interface KbQueryArgs {
  readonly q: string;
  readonly domain: string;
  readonly chunkTypes?: readonly string[];
  readonly topK?: number;
  readonly driver: RagDriverKind;
  readonly dbPath?: string;
  readonly embeddingModelId?: string;
  readonly embeddingEndpoint?: string;
}

function readValue(argv: readonly string[], i: number, flag: string): { value: string; next: number } {
  const token = argv[i]!;
  const eq = token.indexOf("=");
  if (eq > 0) return { value: token.slice(eq + 1), next: i };
  const nxt = argv[i + 1];
  if (nxt === undefined || nxt.startsWith("--")) {
    throw new WireError("INVALID_ARGUMENT", `Flag '${flag}' requires a value`);
  }
  return { value: nxt, next: i + 1 };
}

export function parseKbQueryArgs(argv: readonly string[]): KbQueryArgs {
  let q: string | undefined;
  let domain = "api";
  let chunkTypes: string[] | undefined;
  let topK: number | undefined;
  let driver: RagDriverKind = "auto";
  let dbPath: string | undefined;
  let embeddingModelId: string | undefined;
  let embeddingEndpoint = process.env.APIFORGE_EMBEDDING_URL?.trim();

  const flags = ["--q", "--domain", "--chunk-types", "--top-k", "--driver", "--db", "--embedding", "--embedding-url"];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    const flag = flags.find((f) => token === f || token.startsWith(`${f}=`));
    if (!flag) throw new WireError("INVALID_ARGUMENT", `Unknown flag '${token}' for kb query`);
    const { value, next } = readValue(argv, i, flag);
    i = next;
    switch (flag) {
      case "--q": q = value; break;
      case "--domain": domain = value; break;
      case "--chunk-types": chunkTypes = value.split(",").map((s) => s.trim()).filter(Boolean); break;
      case "--top-k": {
        const trimmed = value.trim();
        const n = trimmed.length === 0 ? Number.NaN : Number(trimmed);
        if (!Number.isInteger(n)) throw new WireError("INVALID_ARGUMENT", "--top-k must be an integer");
        topK = n;
        break;
      }
      case "--driver":
        if (value !== "auto" && value !== "weknora-lite" && value !== "local-sqlite") {
          throw new WireError("INVALID_ARGUMENT", `Unknown --driver '${value}'`);
        }
        driver = value;
        break;
      case "--db": dbPath = value; break;
      case "--embedding": embeddingModelId = value; break;
      case "--embedding-url": embeddingEndpoint = value; break;
    }
  }
  if (q === undefined || q.trim().length === 0) {
    throw new WireError("INVALID_ARGUMENT", "Missing required --q <query>");
  }
  return {
    q,
    domain,
    ...(chunkTypes ? { chunkTypes } : {}),
    ...(topK !== undefined ? { topK } : {}),
    driver,
    ...(dbPath ? { dbPath } : {}),
    ...(embeddingModelId ? { embeddingModelId } : {}),
    ...(embeddingEndpoint ? { embeddingEndpoint } : {}),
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
    const workdir = ctx.workdir ?? process.cwd();
    const safeDb = parsed.dbPath !== undefined ? ctx.assertPathWithinWorkdir(parsed.dbPath) : undefined;
    const driver = createRagEngineDriver({
      driver: parsed.driver,
      workdir,
      ...(safeDb !== undefined ? { dbPath: safeDb } : {}),
    });
    const embedding =
      parsed.embeddingEndpoint && parsed.embeddingModelId
        ? new LoopbackEmbeddingStrategy({
            baseUrl: parsed.embeddingEndpoint,
            modelId: parsed.embeddingModelId,
          })
        : new NoopBm25EmbeddingStrategy(parsed.embeddingModelId);
    try {
      const payload = await runKbQuery({
        driver,
        embedding,
        query: parsed.q,
        domain: parsed.domain,
        ...(parsed.chunkTypes ? { chunkTypes: parsed.chunkTypes } : {}),
        ...(parsed.topK !== undefined ? { topK: parsed.topK } : {}),
      });
      return {
        data: payload,
        textRenderer: (d) =>
          `${d.hits.length} hit(s) for ${d.queryId} (degraded=${String(d.degraded)})\n` +
          d.hits.map((h, i) => `${i + 1}. [${h.chunkType}] ${h.citation.source}#${h.citation.ref} score=${h.score.toFixed(4)}`).join("\n"),
        ndjsonRenderer: (d): readonly NdjsonRecord[] => [
          ...d.hits.map((h): NdjsonRecord => ({ type: "item", payload: h as unknown as Record<string, unknown> })),
          { type: "summary" as const, payload: { queryId: d.queryId, hitCount: d.hits.length, degraded: d.degraded } },
        ],
      };
    } finally {
      await driver.close?.();
    }
  },
};

export function registerKbQueryCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(kbQueryCommand);
}
