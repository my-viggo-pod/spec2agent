import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  DEFAULT_MCP_HOST,
  DEFAULT_MCP_PORT,
  startSelfMcpHttpServer,
  startSelfMcpStdioServer,
  type SelfMcpTransportMode,
} from "../../assets/self-mcp/transports.js";
import { SELF_MCP_TOOLS } from "../../assets/self-mcp/tool-registry.js";
import { parseFlags, parseIntFlag } from "./arg-utils.js";

function waitForShutdownSignal(
  extraPromises: readonly Promise<void>[] = [],
  watchStdinEof = false,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const onStop = () => {
      if (settled) return;
      settled = true;
      process.off("SIGINT", onStop);
      process.off("SIGTERM", onStop);
      if (watchStdinEof) {
        process.stdin.off("end", onStop);
        process.stdin.off("close", onStop);
      }
      resolve();
    };
    process.on("SIGINT", onStop);
    process.on("SIGTERM", onStop);
    if (watchStdinEof) {
      process.stdin.on("end", onStop);
      process.stdin.on("close", onStop);
    }
    for (const p of extraPromises) {
      void p.then(onStop, onStop);
    }
  });
}

export function createMcpCommand(
  dispatcher: CommandDispatcher,
): CommandDefinition<Record<string, unknown>> {
  return {
    name: "mcp",
    description: "Start ApiForge self MCP server (stdio by default, or Bearer-protected 127.0.0.1 HTTP/SSE)",
    implemented: true,
    mutatingOrIo: true,
    wave: "Wave 2 (C13)",
    handler: async (ctx: CommandContext) => {
      const f = parseFlags(
        ctx.argv,
        {
          value: ["--transport", "--host", "--port", "--auth-token"],
        },
        "mcp",
      );

      const rawTransport = (
        f.values.get("--transport") ??
        process.env.MCP_TRANSPORT?.trim() ??
        "stdio"
      ).toLowerCase();
      if (rawTransport !== "stdio" && rawTransport !== "http" && rawTransport !== "sse") {
        throw new WireError(
          "INVALID_ARGUMENT",
          `Invalid --transport '${rawTransport}'. Expected stdio, http, or sse`,
        );
      }
      const transport: SelfMcpTransportMode = rawTransport;
      const workdir = ctx.workdir ?? process.cwd();

      if (transport === "stdio") {
        const running = await startSelfMcpStdioServer({ dispatcher, workdir });
        await waitForShutdownSignal([running.closed], true);
        await running.close();
        return {
          data: { transport: "stdio", tools: SELF_MCP_TOOLS.map((t) => t.name) },
          silent: true,
          textRenderer: () => "",
          ndjsonRenderer: (): readonly NdjsonRecord[] => [],
        };
      }

      const host = f.values.get("--host") ?? DEFAULT_MCP_HOST;
      const port = parseIntFlag(f.values.get("--port"), "--port") ?? DEFAULT_MCP_PORT;
      const authToken =
        f.values.get("--auth-token") ?? process.env.APIFORGE_MCP_TOKEN?.trim();

      const running = await startSelfMcpHttpServer({
        dispatcher,
        workdir,
        transport,
        host,
        port,
        ...(authToken ? { authToken } : {}),
      });
      await waitForShutdownSignal();
      await running.close();

      return {
        data: {
          transport: running.transport,
          url: running.url,
          tools: SELF_MCP_TOOLS.map((t) => t.name),
        },
        textRenderer: (d) => `ApiForge MCP (${String(d.transport)}) stopped (${String(d.url)})`,
        ndjsonRenderer: (d): readonly NdjsonRecord[] => [
          { type: "summary", payload: d },
        ],
      };
    },
  };
}

export function registerMcpCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(createMcpCommand(dispatcher));
}
