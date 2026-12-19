import { createHash, timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { WireError, redactSecrets } from "../core/exit-codes.js";
import { isLoopbackHost } from "../core/network-guard.js";
import { createSelfMcpServer, type SelfMcpServerOptions } from "./self-mcp-server.js";

export type SelfMcpTransportMode = "stdio" | "http" | "sse";

export const DEFAULT_MCP_HOST = "127.0.0.1";
export const DEFAULT_MCP_PORT = 3800;
const MAX_SSE_SESSIONS = 64;
const DEFAULT_RATE_LIMIT_PER_MINUTE = 120;

function extractHostnameFromHeader(headerVal: string): string | null {
  try {
    const parsed = new URL(headerVal.includes("://") ? headerVal : `http://${headerVal}`);
    return parsed.hostname;
  } catch {
    return null;
  }
}

function isAllowedLoopbackHeader(headerVal: string | undefined): boolean {
  if (!headerVal) return true;
  const hostname = extractHostnameFromHeader(headerVal.trim());
  return hostname !== null && isLoopbackHost(hostname);
}

class HttpRequestError extends Error {
  public readonly statusCode: number;
  public constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

function formatHostForUrl(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

/**
 * 定长 SHA-256 常量时间 Bearer Token 校验（消除长度时序侧信道，非 stdio 传输强制启用）
 */
export function verifyBearerToken(
  authHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!authHeader || !expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match?.[1]) return false;
  const providedDigest = createHash("sha256").update(match[1], "utf8").digest();
  const expectedDigest = createHash("sha256").update(expectedToken, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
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
      throw new HttpRequestError(413, "Request body exceeds 2 MiB limit");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpRequestError(400, "Invalid JSON request body");
  }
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
): Promise<{ readonly closed: Promise<void>; close(): Promise<void> }> {
  const server = createSelfMcpServer(options);
  const transport = new StdioServerTransport();
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const onTransportClose = () => resolveClosed();
  transport.onclose = onTransportClose;
  await server.connect(transport);
  return {
    closed,
    close: async () => {
      await server.close().catch(() => {});
      resolveClosed();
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
    readonly rateLimitPerMinute?: number;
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
  const urlHost = formatHostForUrl(host);
  const enforceLoopbackHeaders = isLoopbackHost(host);
  const rateLimit = options.rateLimitPerMinute ?? DEFAULT_RATE_LIMIT_PER_MINUTE;
  const rateWindows = new Map<string, { count: number; resetAt: number }>();

  const server = http.createServer(async (req, res) => {
    try {
      if (enforceLoopbackHeaders) {
        if (!isAllowedLoopbackHeader(req.headers.host)) {
          res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: { code: "PERMISSION_DENIED", message: "Forbidden Host header" } }));
          return;
        }
        if (req.headers.origin && !isAllowedLoopbackHeader(req.headers.origin)) {
          res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: { code: "PERMISSION_DENIED", message: "Forbidden Origin header" } }));
          return;
        }
      }

      const clientKey = req.socket.remoteAddress ?? "unknown";
      const now = Date.now();
      const bucket = rateWindows.get(clientKey);
      if (!bucket || now >= bucket.resetAt) {
        rateWindows.set(clientKey, { count: 1, resetAt: now + 60_000 });
      } else {
        bucket.count += 1;
        if (bucket.count > rateLimit) {
          const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
          res.writeHead(429, {
            "Content-Type": "application/json; charset=utf-8",
            "Retry-After": String(retryAfter),
          });
          res.end(JSON.stringify({ ok: false, error: { code: "RATE_LIMITED", message: "Too many requests" } }));
          return;
        }
      }

      if (!verifyBearerToken(req.headers.authorization, authToken)) {
        sendUnauthorized(res);
        return;
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(req.url ?? "/", `http://${urlHost}`);
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Malformed request URL" }));
        return;
      }
      const pathname = parsedUrl.pathname;

      if (options.transport === "http" && pathname === "/mcp") {
        const mcpServer = createSelfMcpServer(options);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          void transport.close().catch(() => {});
          void mcpServer.close().catch(() => {});
        };
        res.once("close", cleanup);
        try {
          await mcpServer.connect(transport);
          const body = req.method === "POST" ? await readJsonBody(req) : undefined;
          await transport.handleRequest(req, res, body);
        } catch (err) {
          cleanup();
          throw err;
        }
        return;
      }

      if (options.transport === "sse" && req.method === "GET" && pathname === "/sse") {
        if (sseSessions.size >= MAX_SSE_SESSIONS) {
          res.writeHead(429, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: `Max concurrent SSE sessions (${MAX_SSE_SESSIONS}) reached` }));
          return;
        }
        const mcpServer = createSelfMcpServer(options);
        const transport = new SSEServerTransport("/messages", res);
        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          sseSessions.delete(transport.sessionId);
          void mcpServer.close().catch(() => {});
        };
        sseSessions.set(transport.sessionId, {
          transport,
          close: async () => {
            cleaned = true;
            await mcpServer.close().catch(() => {});
          },
        });
        res.once("close", cleanup);
        try {
          await mcpServer.connect(transport);
        } catch (err) {
          cleanup();
          throw err;
        }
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
        const statusCode = err instanceof HttpRequestError ? err.statusCode : 500;
        const rawMsg = err instanceof Error ? err.message : String(err);
        res.writeHead(statusCode, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: redactSecrets(rawMsg),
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
    url: `http://${urlHost}:${addr.port}${endpoint}`,
    close: async () => {
      for (const s of sseSessions.values()) {
        await s.close();
      }
      sseSessions.clear();
      const closePromise = new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      server.closeAllConnections?.();
      await closePromise;
    },
  };
}
