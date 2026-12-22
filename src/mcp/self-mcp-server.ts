import { McpServer, fromJsonSchema } from "@modelcontextprotocol/server";
import { EnvelopeFormatter } from "../core/envelope.js";
import { WireError } from "../core/exit-codes.js";
import { CommandDispatcher } from "../dispatcher/command-dispatcher.js";
import {
  SELF_MCP_TOOL_BY_NAME,
  SELF_MCP_TOOLS,
  searchSelfMcpTools,
  validateMcpToolArguments,
  type SelfMcpToolSpec,
} from "./tool-registry.js";

export type SelfMcpToolMode = "individual" | "dynamic";

export const DYNAMIC_MCP_META_TOOL_NAMES = ["search_tools", "execute_tool"] as const;

export interface SelfMcpServerOptions {
  readonly dispatcher: CommandDispatcher;
  readonly workdir: string;
  readonly serverName?: string;
  readonly serverVersion?: string;
  readonly toolMode?: SelfMcpToolMode;
}

/**
 * 内存隔离分发：复制已注册命令至独立 CommandDispatcher，捕获 stdout/stderr 避免污染 stdio MCP 通道
 */
export async function dispatchToolCaptured(
  sourceDispatcher: CommandDispatcher,
  argv: readonly string[],
  workdir: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const formatter = new EnvelopeFormatter({
    stdout: {
      write(chunk: string | Uint8Array): boolean {
        stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    },
    stderr: {
      write(chunk: string | Uint8Array): boolean {
        stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    },
  });

  const isolated = sourceDispatcher.forkWithFormatter(formatter);
  // 可信控制面参数必须前置，防止不可信工具参数中的 "--" 或 "--dry-run" 劫持全局标志解析
  const outcome = await isolated.dispatch(["--workdir", workdir, "--json", ...argv]);
  return {
    exitCode: outcome.exitCode,
    stdout: stdout.trim(),
    stderr: stderr.trim(),
  };
}

async function executeSelfMcpToolSpec(
  options: SelfMcpServerOptions,
  spec: SelfMcpToolSpec,
  rawArgs: unknown,
): Promise<{ isError?: boolean; content: Array<{ type: "text"; text: string }> }> {
  let args: Record<string, unknown>;
  try {
    args = validateMcpToolArguments(spec, rawArgs);
  } catch (err) {
    const wireErr =
      err instanceof WireError
        ? err
        : new WireError("INVALID_ARGUMENT", err instanceof Error ? err.message : String(err));
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify(wireErr.toErrorEnvelope()) }],
    };
  }
  const argv = spec.toArgv(args);
  const result = await dispatchToolCaptured(options.dispatcher, argv, options.workdir);

  if (result.exitCode !== 0) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text:
            result.stderr ||
            JSON.stringify(
              new WireError(
                "INTERNAL_ERROR",
                `Tool '${spec.name}' exited with code ${result.exitCode}`,
              ).toErrorEnvelope(),
            ),
        },
      ],
    };
  }

  return {
    content: [{ type: "text", text: result.stdout }],
  };
}

/**
 * 构建 Spec2Agent 自身 MCP Server 实例（官方 SDK v2 McpServer，支持 2026-07-28 与 2025 双栈、individual/dynamic 双模式、零 Redis）
 */
export function createSelfMcpServer(options: SelfMcpServerOptions): McpServer {
  const server = new McpServer({
    name: options.serverName ?? "spec2agent",
    version: options.serverVersion ?? "0.1.0",
  });

  const toolMode: SelfMcpToolMode = options.toolMode ?? "individual";

  if (toolMode === "dynamic") {
    server.registerTool(
      "search_tools",
      {
        description:
          "Search available Spec2Agent CLI tools by keyword and return matching tool names, CLI commands, descriptions, and JSON inputSchemas",
        inputSchema: fromJsonSchema({
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Optional keyword query matching tool name, CLI command, or description",
            },
            limit: {
              type: "integer",
              description: "Maximum number of tools to return (default: all matching tools)",
            },
          },
        }),
      },
      async (rawArgs) => {
        const rec =
          rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};
        if (rec.query !== undefined && typeof rec.query !== "string") {
          const err = new WireError("INVALID_ARGUMENT", "Argument 'query' for 'search_tools' must be a string");
          return { isError: true, content: [{ type: "text", text: JSON.stringify(err.toErrorEnvelope()) }] };
        }
        if (rec.limit !== undefined && (typeof rec.limit !== "number" || !Number.isInteger(rec.limit) || rec.limit <= 0)) {
          const err = new WireError("INVALID_ARGUMENT", "Argument 'limit' for 'search_tools' must be a positive integer");
          return { isError: true, content: [{ type: "text", text: JSON.stringify(err.toErrorEnvelope()) }] };
        }
        const matched = searchSelfMcpTools(rec.query, rec.limit);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                data: {
                  mode: "dynamic",
                  total: matched.length,
                  tools: matched.map((t) => ({
                    name: t.name,
                    cliCommand: t.cliCommand,
                    description: t.description,
                    inputSchema: t.inputSchema,
                  })),
                },
              }),
            },
          ],
        };
      },
    );

    server.registerTool(
      "execute_tool",
      {
        description:
          "Execute any Spec2Agent MCP tool by name with validated JSON arguments (discover names and schemas via search_tools)",
        inputSchema: fromJsonSchema({
          type: "object",
          required: ["name"],
          properties: {
            name: {
              type: "string",
              description: "Target Spec2Agent MCP tool name (e.g. spec2agent_parse, spec2agent_preview)",
            },
            arguments: {
              type: "object",
              description: "JSON arguments object matching the target tool's inputSchema",
            },
          },
        }),
      },
      async (rawArgs) => {
        const rec =
          rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};
        const toolName = typeof rec.name === "string" ? rec.name.trim() : "";
        if (!toolName) {
          const err = new WireError("INVALID_ARGUMENT", "Missing required argument 'name' for MCP tool 'execute_tool'");
          return { isError: true, content: [{ type: "text", text: JSON.stringify(err.toErrorEnvelope()) }] };
        }
        const spec = SELF_MCP_TOOL_BY_NAME.get(toolName);
        if (!spec) {
          const err = new WireError("INVALID_ARGUMENT", `Unknown MCP tool '${toolName}'`);
          return { isError: true, content: [{ type: "text", text: JSON.stringify(err.toErrorEnvelope()) }] };
        }
        return executeSelfMcpToolSpec(options, spec, rec.arguments);
      },
    );

    return server;
  }

  for (const spec of SELF_MCP_TOOLS) {
    server.registerTool(
      spec.name,
      {
        description: spec.description,
        inputSchema: fromJsonSchema(spec.inputSchema as Record<string, unknown>),
      },
      async (rawArgs) => executeSelfMcpToolSpec(options, spec, rawArgs),
    );
  }

  return server;
}
