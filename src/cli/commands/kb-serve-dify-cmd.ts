import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  DEFAULT_DIFY_KB_PORT,
  startDifyExternalKbServer,
} from "../../knowledge/dify-external-kb-server.js";
import {
  parseDriverKind,
  parseEnumFlag,
  parseFlags,
  parseIntFlag,
  waitForShutdownSignal,
} from "./arg-utils.js";
import { type EmbeddingEngineKind, withKnowledgeRuntime } from "./knowledge-factory.js";

export const kbServeDifyCommand: CommandDefinition<Record<string, unknown>> = {
  name: "kb serve-dify",
  description:
    "Serve a Dify-compatible External Knowledge Base POST /retrieval endpoint over loopback HTTP",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 3 (C16)",
  handler: async (ctx: CommandContext) => {
    const f = parseFlags(
      ctx.argv,
      {
        bool: ["--allow-non-loopback"],
        value: [
          "--host",
          "--port",
          "--auth-token",
          "--driver",
          "--db",
          "--embedding",
          "--embedding-url",
          "--embedding-engine",
        ],
      },
      "kb serve-dify",
    );

    const authToken =
      f.values.get("--auth-token")?.trim() || process.env.SPEC2AGENT_DIFY_KB_TOKEN?.trim() || "";
    if (!authToken) {
      throw new WireError(
        "AUTH_REQUIRED",
        "Missing --auth-token (or SPEC2AGENT_DIFY_KB_TOKEN) for kb serve-dify",
        { hint: "Pass --auth-token <secret> or set SPEC2AGENT_DIFY_KB_TOKEN" },
      );
    }

    const host = f.values.get("--host") ?? "127.0.0.1";
    const allowNonLoopback = f.bools.has("--allow-non-loopback");
    const port =
      parseIntFlag(f.values.get("--port"), "--port", { min: 0, max: 65535 }) ??
      DEFAULT_DIFY_KB_PORT;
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

    return withKnowledgeRuntime(
      ctx,
      {
        driver,
        embeddingEngine,
        ...(dbPath !== undefined ? { dbPath } : {}),
        ...(embeddingModelId !== undefined ? { embeddingModelId } : {}),
        ...(embeddingEndpoint !== undefined ? { embeddingEndpoint } : {}),
      },
      async ({ driver: resolvedDriver, embedding }) => {
        const handle = await startDifyExternalKbServer({
          driver: resolvedDriver,
          embedding,
          authToken,
          host,
          port,
          allowNonLoopback,
        });
        try {
          await waitForShutdownSignal();
        } finally {
          await handle.close();
        }
        const payload = {
          url: handle.url,
          endpoint: `${handle.url}/retrieval`,
          driver: resolvedDriver.id,
        };
        return {
          data: payload,
          textRenderer: (d) =>
            `Dify External KB server stopped (was serving ${String(d.endpoint)} via ${String(d.driver)})`,
          ndjsonRenderer: (d): readonly NdjsonRecord[] => [{ type: "summary", payload: d }],
        };
      },
    );
  },
};

export function registerKbServeDifyCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(kbServeDifyCommand);
}
