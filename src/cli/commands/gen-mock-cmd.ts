import fs from "node:fs/promises";
import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import { DefaultMockGenStrategy } from "../../verification/mock-generator.js";
import { startLocalMockServer } from "../../verification/mock-server.js";
import { loadApiSpecFile } from "../../verification/schema-resolver.js";
import { DEFAULT_PREVIEW_SERVE_PORT } from "../../verification/types.js";
import { parseFlags, parseIntFlag } from "./arg-utils.js";

async function waitForShutdownSignal(): Promise<void> {
  await new Promise<void>((resolve) => {
    const onStop = () => {
      process.off("SIGINT", onStop);
      process.off("SIGTERM", onStop);
      resolve();
    };
    process.on("SIGINT", onStop);
    process.on("SIGTERM", onStop);
  });
}

export const genMockCommand: CommandDefinition<Record<string, unknown>> = {
  name: "gen-mock",
  description: "Generate deterministic 200/4xx/5xx mock bundles and optionally serve locally",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 2 (C12)",
  handler: async (ctx: CommandContext) => {
    const f = parseFlags(
      ctx.argv,
      {
        value: ["--input", "--output", "--port"],
        bool: ["--serve", "--enhance"],
      },
      "gen-mock",
    );
    const input = f.values.get("--input");
    if (!input) throw new WireError("INVALID_ARGUMENT", "Missing required --input <openapi>");
    const port = parseIntFlag(f.values.get("--port"), "--port") ?? DEFAULT_PREVIEW_SERVE_PORT;
    const safeInput = ctx.assertPathWithinWorkdir(input);
    const spec = await loadApiSpecFile(safeInput);

    const strategy = new DefaultMockGenStrategy();
    const bundle = await strategy.generate(spec, { enhance: f.bools.has("--enhance") });

    const writtenFiles: string[] = [];
    const outDirRaw = f.values.get("--output");
    if (outDirRaw) {
      const safeOutDir = ctx.assertPathWithinWorkdir(outDirRaw);
      await fs.mkdir(safeOutDir, { recursive: true });
      const mocksPath = path.join(safeOutDir, "mocks.json");
      await fs.writeFile(mocksPath, `${JSON.stringify(bundle, null, 2)}\n`, "utf8");
      writtenFiles.push(mocksPath);
    }

    let servedUrl: string | undefined;
    if (f.bools.has("--serve")) {
      const server = await startLocalMockServer({ bundle, port });
      servedUrl = server.url;
      await waitForShutdownSignal();
      await server.close();
    }

    const payload: Record<string, unknown> = {
      strategyId: strategy.id,
      apiTitle: bundle.apiTitle,
      endpointCount: bundle.endpointCount,
      mockSetsPerEndpoint: bundle.mockSetsPerEndpoint,
      contentHash: bundle.contentHash,
      writtenFiles,
      ...(servedUrl ? { servedUrl } : {}),
      endpoints: bundle.endpoints,
    };

    return {
      data: payload,
      textRenderer: (d) =>
        `Generated mocks for ${String(d.apiTitle)}: endpoints=${String(d.endpointCount)}, sets/endpoint=${String(d.mockSetsPerEndpoint)}`,
      ndjsonRenderer: (d): readonly NdjsonRecord[] => [
        ...bundle.endpoints.map(
          (ep): NdjsonRecord => ({
            type: "item",
            payload: { method: ep.method, path: ep.path, operationId: ep.operationId, scenarios: ep.scenarios.length },
          }),
        ),
        { type: "summary", payload: { endpointCount: d.endpointCount, mockSetsPerEndpoint: d.mockSetsPerEndpoint, writtenFiles: d.writtenFiles } },
      ],
    };
  },
};

export function registerGenMockCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(genMockCommand);
}
