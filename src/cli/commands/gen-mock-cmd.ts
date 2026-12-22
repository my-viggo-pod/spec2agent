import fs from "node:fs/promises";
import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  DEFAULT_PREVIEW_SERVE_PORT,
  DefaultMockGenStrategy,
  SemanticBusinessMockGenStrategy,
  loadApiSpecFile,
  runPrismMock,
  startLocalMockServer,
  type MockEngineKind,
} from "../../verification/index.js";
import { parseEnumFlag, parseFlags, parseIntFlag, waitForShutdownSignal } from "./arg-utils.js";

export const genMockCommand: CommandDefinition<Record<string, unknown>> = {
  name: "gen-mock",
  description: "Generate deterministic 200/4xx/5xx mock bundles and optionally serve locally (builtin or Prism)",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 3 (C17)",
  handler: async (ctx: CommandContext) => {
    const f = parseFlags(
      ctx.argv,
      {
        value: ["--input", "--output", "--port", "--strategy", "--engine"],
        bool: ["--serve", "--enhance"],
      },
      "gen-mock",
    );
    const input = f.values.get("--input");
    if (!input) throw new WireError("INVALID_ARGUMENT", "Missing required --input <openapi>");
    const port =
      parseIntFlag(f.values.get("--port"), "--port", { min: 0, max: 65535 }) ??
      DEFAULT_PREVIEW_SERVE_PORT;
    const strategyKind = parseEnumFlag(
      f.values.get("--strategy"),
      "--strategy",
      ["default", "semantic"] as const,
      "default",
    );
    const engine = parseEnumFlag<MockEngineKind>(
      f.values.get("--engine"),
      "--engine",
      ["builtin", "prism"],
      "builtin",
    );
    const safeInput = ctx.assertPathWithinWorkdir(input);
    const workdir = ctx.workdir ?? process.cwd();

    if (engine === "prism") {
      const prismRes = await runPrismMock({
        inputPath: safeInput,
        workdir,
        port,
      });
      const payload: Record<string, unknown> = {
        engine: "prism",
        input: safeInput,
        exitCode: prismRes.exitCode,
        command: prismRes.command,
        args: prismRes.args,
      };
      return {
        data: payload,
        textRenderer: (d) =>
          `Prism mock finished for ${String(d.input)} (exitCode=${String(d.exitCode)})`,
        ndjsonRenderer: (d): readonly NdjsonRecord[] => [{ type: "summary", payload: d }],
      };
    }

    const spec = await loadApiSpecFile(safeInput);

    const strategy =
      strategyKind === "semantic"
        ? new SemanticBusinessMockGenStrategy()
        : new DefaultMockGenStrategy();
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
      try {
        await waitForShutdownSignal();
      } finally {
        await server.close();
      }
    }

    const payload: Record<string, unknown> = {
      engine: "builtin",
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
