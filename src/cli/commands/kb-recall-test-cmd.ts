import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import { AdaptiveChunkingStrategy } from "../../knowledge/chunker/adaptive-chunker.js";
import { loadQaDataset } from "../../knowledge/eval/dataset.js";
import { runRecallTest } from "../../knowledge/eval/recall-service.js";
import type { RecallReport } from "../../knowledge/eval/types.js";
import {
  createRagEngineDriver,
  type RagDriverKind,
} from "../../knowledge/driver/driver-factory.js";
import { LoopbackEmbeddingStrategy } from "../../knowledge/embedding/loopback-embedding-strategy.js";
import { NoopBm25EmbeddingStrategy } from "../../knowledge/embedding/noop-bm25-embedding-strategy.js";
import { parseFlags, parseIntFlag } from "./arg-utils.js";

export const kbRecallTestCommand: CommandDefinition<RecallReport> = {
  name: "kb recall-test",
  description: "Evaluate knowledge base recall with OHR-Bench cascade attribution",
  implemented: true,
  mutatingOrIo: false,
  wave: "Wave 2 (C09)",
  handler: async (ctx: CommandContext) => {
    const f = parseFlags(
      ctx.argv,
      {
        value: ["--domain", "--dataset", "--top-k", "--driver", "--db", "--embedding", "--embedding-url"],
        bool: ["--with-attribution"],
      },
      "kb recall-test",
    );
    const dataset = f.values.get("--dataset");
    if (!dataset) throw new WireError("INVALID_ARGUMENT", "Missing required --dataset <qa.jsonl>");
    const domain = f.values.get("--domain") ?? "api";
    const driverKind = (f.values.get("--driver") ?? "auto") as RagDriverKind;
    if (!["auto", "weknora-lite", "local-sqlite"].includes(driverKind)) {
      throw new WireError("INVALID_ARGUMENT", `Unknown --driver '${driverKind}'`);
    }
    const topK = parseIntFlag(f.values.get("--top-k"), "--top-k");
    const records = loadQaDataset(ctx.assertPathWithinWorkdir(dataset));
    const dbRaw = f.values.get("--db");
    const safeDb = dbRaw !== undefined ? ctx.assertPathWithinWorkdir(dbRaw) : undefined;
    const modelId = f.values.get("--embedding");
    const endpoint = f.values.get("--embedding-url") ?? process.env.APIFORGE_EMBEDDING_URL?.trim();

    const driver = createRagEngineDriver({
      driver: driverKind,
      workdir: ctx.workdir ?? process.cwd(),
      ...(safeDb !== undefined ? { dbPath: safeDb } : {}),
    });
    const embedding =
      endpoint && modelId
        ? new LoopbackEmbeddingStrategy({ baseUrl: endpoint, modelId })
        : new NoopBm25EmbeddingStrategy(modelId);
    try {
      const report = await runRecallTest({
        driver,
        embedding,
        chunker: new AdaptiveChunkingStrategy(),
        domain,
        dataset: records,
        ...(topK !== undefined ? { topK } : {}),
        withAttribution: f.bools.has("--with-attribution"),
      });
      return {
        data: report,
        textRenderer: (d) =>
          `recall-test domain=${d.domain} queries=${d.totalQueries} hitRate=${d.metrics.hitRate} mrr=${d.metrics.mrr} ndcg10=${d.metrics.ndcg10} missed=${d.missed.length} degraded=${String(d.degraded)}`,
        ndjsonRenderer: (d): readonly NdjsonRecord[] => [
          ...d.missed.map((m): NdjsonRecord => ({ type: "item", payload: m as unknown as Record<string, unknown> })),
          { type: "summary", payload: { domain: d.domain, metrics: d.metrics, degraded: d.degraded } },
        ],
      };
    } finally {
      await driver.close?.();
    }
  },
};

export function registerKbRecallTestCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(kbRecallTestCommand);
}
