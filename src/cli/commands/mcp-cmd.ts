import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  DYNAMIC_MCP_META_TOOL_NAMES,
  type SelfMcpToolMode,
} from "../../mcp/self-mcp-server.js";
import {
  DEFAULT_MCP_HOST,
  DEFAULT_MCP_PORT,
  startSelfMcpHttpServer,
  startSelfMcpStdioServer,
  type SelfMcpTransportMode,
} from "../../mcp/transports.js";
import { SELF_MCP_TOOLS } from "../../mcp/tool-registry.js";
import { parseEnumFlag, parseFlags, parseIntFlag, waitForShutdownSignal } from "./arg-utils.js";

export function createMcpCommand(
  dispatcher: CommandDispatcher,
): CommandDefinition<Record<string, unknown>> {
  return {
    name: "mcp",
    description:
      "Start Spec2Agent self MCP v2 server (stdio by default, or Bearer-protected 127.0.0.1 HTTP/SSE; supports --tool-mode individual|dynamic)",
    implemented: true,
    mutatingOrIo: true,
    wave: "Wave 3 (C14)",
    handler: async (ctx: CommandContext) => {
      const f = parseFlags(
        ctx.argv,
        {
          value: ["--transport", "--host", "--port", "--auth-token", "--tool-mode"],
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
      const toolMode = parseEnumFlag<SelfMcpToolMode>(
        f.values.get("--tool-mode"),
        "--tool-mode",
        ["individual", "dynamic"],
        "individual",
      );
      const exposedTools =
        toolMode === "dynamic"
          ? [...DYNAMIC_MCP_META_TOOL_NAMES]
          : SELF_MCP_TOOLS.map((t) => t.name);
      const workdir = ctx.workdir ?? process.cwd();

      if (transport === "stdio") {
        const running = await startSelfMcpStdioServer({ dispatcher, workdir, toolMode });
        try {
          await waitForShutdownSignal([running.closed], true);
        } finally {
          await running.close();
        }
        return {
          data: { transport: "stdio", toolMode, tools: exposedTools },
          silent: true,
          textRenderer: () => "",
          ndjsonRenderer: (): readonly NdjsonRecord[] => [],
        };
      }

      const host = f.values.get("--host") ?? DEFAULT_MCP_HOST;
      const port =
        parseIntFlag(f.values.get("--port"), "--port", { min: 0, max: 65535 }) ?? DEFAULT_MCP_PORT;
      const authToken =
        f.values.get("--auth-token") ?? process.env.SPEC2AGENT_MCP_TOKEN?.trim();

      const running = await startSelfMcpHttpServer({
        dispatcher,
        workdir,
        transport,
        toolMode,
        host,
        port,
        ...(authToken ? { authToken } : {}),
      });
      try {
        await waitForShutdownSignal();
      } finally {
        await running.close();
      }

      return {
        data: {
          transport: running.transport,
          toolMode,
          url: running.url,
          tools: exposedTools,
        },
        textRenderer: (d) =>
          `Spec2Agent MCP (${String(d.transport)}, mode=${String(d.toolMode)}) stopped (${String(d.url)})`,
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
