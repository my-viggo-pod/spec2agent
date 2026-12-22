import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import { loadQaDataset } from "../../knowledge/eval/dataset.js";
import { runRecallTest } from "../../knowledge/eval/recall-service.js";
import type { RecallReport } from "../../knowledge/eval/types.js";
import { parseDriverKind, parseEnumFlag, parseFlags, parseIntFlag } from "./arg-utils.js";
import {
  withKnowledgeRuntime,
  type ChunkerKind,
  type EmbeddingEngineKind,
} from "./knowledge-factory.js";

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
        value: [
          "--domain",
          "--dataset",
          "--top-k",
          "--driver",
          "--db",
          "--embedding",
          "--embedding-url",
          "--embedding-engine",
          "--chunker",
        ],
        bool: ["--with-attribution"],
      },
      "kb recall-test",
    );
    const dataset = f.values.get("--dataset");
    if (!dataset) throw new WireError("INVALID_ARGUMENT", "Missing required --dataset <qa.jsonl>");
    const domain = f.values.get("--domain") ?? "api";
    const driverKind = parseDriverKind(f.values.get("--driver"));
    const topK = parseIntFlag(f.values.get("--top-k"), "--top-k");
    const records = loadQaDataset(ctx.assertPathWithinWorkdir(dataset));
    const dbRaw = f.values.get("--db");
    const modelId = f.values.get("--embedding");
    const endpoint = f.values.get("--embedding-url") ?? process.env.SPEC2AGENT_EMBEDDING_URL?.trim();
    const embeddingEngine = parseEnumFlag<EmbeddingEngineKind>(
      f.values.get("--embedding-engine"),
      "--embedding-engine",
      ["auto", "noop", "loopback", "local-onnx"],
      "auto",
    );
    const chunkerKind = parseEnumFlag<ChunkerKind>(
      f.values.get("--chunker"),
      "--chunker",
      ["adaptive", "module"],
      "adaptive",
    );

    return withKnowledgeRuntime(
      ctx,
      {
        driver: driverKind,
        ...(dbRaw !== undefined ? { dbPath: dbRaw } : {}),
        ...(modelId !== undefined ? { embeddingModelId: modelId } : {}),
        ...(endpoint ? { embeddingEndpoint: endpoint } : {}),
        embeddingEngine,
        chunker: chunkerKind,
      },
      async ({ driver, embedding, chunker }) => {
        const report = await runRecallTest({
          driver,
          embedding,
          chunker,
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
            ...d.missed.map(
              (m): NdjsonRecord => ({
                type: "item",
                payload: m as unknown as Record<string, unknown>,
              }),
            ),
            {
              type: "summary",
              payload: { domain: d.domain, metrics: d.metrics, degraded: d.degraded },
            },
          ],
        };
      },
    );
  },
};

export function registerKbRecallTestCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(kbRecallTestCommand);
}
