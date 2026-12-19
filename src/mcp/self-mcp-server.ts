import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { EnvelopeFormatter } from "../core/envelope.js";
import { WireError } from "../core/exit-codes.js";
import { CommandDispatcher } from "../dispatcher/command-dispatcher.js";
import { SELF_MCP_TOOL_BY_NAME, SELF_MCP_TOOLS, validateMcpToolArguments } from "./tool-registry.js";

export interface SelfMcpServerOptions {
  readonly dispatcher: CommandDispatcher;
  readonly workdir: string;
  readonly serverName?: string;
  readonly serverVersion?: string;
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

/**
 * 构建 ApiForge 自身 MCP Server 实例（薄封装路由至 CommandDispatcher，零 Redis 依赖）
 */
export function createSelfMcpServer(options: SelfMcpServerOptions): Server {
  const server = new Server(
    {
      name: options.serverName ?? "api-forge",
      version: options.serverVersion ?? "0.1.0",
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: SELF_MCP_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const toolName = req.params.name;
    const spec = SELF_MCP_TOOL_BY_NAME.get(toolName);
    if (!spec) {
      const err = new WireError("INVALID_ARGUMENT", `Unknown MCP tool '${toolName}'`);
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify(err.toErrorEnvelope()) }],
      };
    }

    let args: Record<string, unknown>;
    try {
      args = validateMcpToolArguments(spec, req.params.arguments);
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
                new WireError("INTERNAL_ERROR", `Tool '${toolName}' exited with code ${result.exitCode}`).toErrorEnvelope(),
              ),
          },
        ],
      };
    }

    return {
      content: [{ type: "text", text: result.stdout }],
    };
  });

  return server;
}
