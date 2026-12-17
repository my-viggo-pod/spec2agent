import { timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { WireError } from "../../core/exit-codes.js";
import { createSelfMcpServer, type SelfMcpServerOptions } from "./self-mcp-server.js";

export type SelfMcpTransportMode = "stdio" | "http" | "sse";

export const DEFAULT_MCP_HOST = "127.0.0.1";
export const DEFAULT_MCP_PORT = 3800;

/**
 * 常量时间 Bearer Token 校验（非 stdio 传输强制启用）
 */
export function verifyBearerToken(
  authHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!authHeader || !expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match?.[1]) return false;
  const provided = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

function sendUnauthorized(res: ServerResponse): void {
  res.writeHead(401, {
    "Content-Type": "application/json; charset=utf-8",
    "WWW-Authenticate": 'Bearer realm="api-forge-mcp"',
  });
  res.end(
    JSON.stringify({
      ok: false,
      error: {
        code: "AUTH_REQUIRED",
        message: "Missing or invalid Bearer token",
        exit_code: 8,
      },
    }),
  );
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 2 * 1024 * 1024) {
      throw new Error("Request body exceeds 2 MiB limit");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text.length > 0 ? JSON.parse(text) : undefined;
}

export interface RunningMcpHttpServer {
  readonly transport: "http" | "sse";
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

/**
 * 启动默认 stdio MCP Server（零端口监听、零 Redis）
 */
export async function startSelfMcpStdioServer(
  options: SelfMcpServerOptions,
): Promise<{ close(): Promise<void> }> {
  const server = createSelfMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return {
    close: async () => {
      await server.close().catch(() => {});
    },
  };
}

/**
 * 启动受 Bearer Token 保护的本地 HTTP (Streamable HTTP /mcp) 或 SSE (/sse + /messages) MCP Server
 * 默认仅绑定 127.0.0.1，缺失令牌时抛出 AUTH_REQUIRED（退出码 8），全内存管理零 Redis
 */
export async function startSelfMcpHttpServer(
  options: SelfMcpServerOptions & {
    readonly transport: "http" | "sse";
    readonly host?: string;
    readonly port?: number;
    readonly authToken?: string;
  },
): Promise<RunningMcpHttpServer> {
  const authToken = options.authToken?.trim();
  if (!authToken) {
    throw new WireError(
      "AUTH_REQUIRED",
      `MCP '${options.transport}' transport requires a Bearer token via --auth-token or APIFORGE_MCP_TOKEN`,
      {
        hint: "Pass --auth-token <secret> or set APIFORGE_MCP_TOKEN, or use default --transport stdio",
      },
    );
  }

  const host = options.host ?? DEFAULT_MCP_HOST;
  const port = options.port ?? DEFAULT_MCP_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new WireError("INVALID_ARGUMENT", `Invalid --port '${port}'`);
  }

  const sseSessions = new Map<string, { transport: SSEServerTransport; close: () => Promise<void> }>();

  const server = http.createServer(async (req, res) => {
    if (!verifyBearerToken(req.headers.authorization, authToken)) {
      sendUnauthorized(res);
      return;
    }

    const parsedUrl = new URL(req.url ?? "/", `http://${host}`);
    const pathname = parsedUrl.pathname;

    try {
      if (options.transport === "http" && pathname === "/mcp") {
        const mcpServer = createSelfMcpServer(options);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        await mcpServer.connect(transport);
        const body = req.method === "POST" ? await readJsonBody(req) : undefined;
        await transport.handleRequest(req, res, body);
        res.on("close", () => {
          void transport.close();
          void mcpServer.close();
        });
        return;
      }

      if (options.transport === "sse" && req.method === "GET" && pathname === "/sse") {
        const mcpServer = createSelfMcpServer(options);
        const transport = new SSEServerTransport("/messages", res);
        sseSessions.set(transport.sessionId, {
          transport,
          close: async () => {
            await mcpServer.close().catch(() => {});
          },
        });
        res.on("close", () => {
          sseSessions.delete(transport.sessionId);
          void mcpServer.close();
        });
        await mcpServer.connect(transport);
        return;
      }

      if (options.transport === "sse" && req.method === "POST" && pathname === "/messages") {
        const sessionId = parsedUrl.searchParams.get("sessionId") ?? "";
        const entry = sseSessions.get(sessionId);
        if (!entry) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Unknown SSE sessionId" }));
          return;
        }
        const body = await readJsonBody(req);
        await entry.transport.handlePostMessage(req, res, body);
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found" }));
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address() as { port: number };
  const endpoint = options.transport === "http" ? "/mcp" : "/sse";
  return {
    transport: options.transport,
    host,
    port: addr.port,
    url: `http://${host}:${addr.port}${endpoint}`,
    close: async () => {
      for (const s of sseSessions.values()) {
        await s.close();
      }
      sseSessions.clear();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
