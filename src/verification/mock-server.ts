import http from "node:http";
import { WireError } from "../core/exit-codes.js";
import { isLoopbackHost } from "../core/network-guard.js";
import { DEFAULT_PREVIEW_SERVE_PORT, type EndpointMockSet, type MockBundle } from "./types.js";

function compilePathRegex(template: string): RegExp {
  const escaped = template
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\\\{[^}]+\\\}/g, "[^/]+")
    .replace(/:([A-Za-z0-9_]+)/g, "[^/]+");
  return new RegExp(`^${escaped}$`);
}

function isParamSegment(seg: string): boolean {
  return (seg.startsWith("{") && seg.endsWith("}")) || seg.startsWith(":");
}

/**
 * 计算路径模板的静态段特异性：静态段越多、总段数越多越优先，避免 `/users/{id}` 抢先匹配 `/users/me`
 */
function routeSpecificity(template: string): { staticCount: number; segmentCount: number } {
  const segments = template.split("/").filter(Boolean);
  let staticCount = 0;
  for (const seg of segments) {
    if (!isParamSegment(seg)) {
      staticCount += 1;
    }
  }
  return { staticCount, segmentCount: segments.length };
}

export interface LocalMockServerOptions {
  readonly bundle: MockBundle;
  readonly port?: number;
  readonly previewHtml?: string;
}

export interface RunningMockServer {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

/**
 * 零 Docker 本地 loopback HTTP Mock 与 Preview 服务器（严格绑定 127.0.0.1，兼容 Prefer: code=400|500）
 */
export async function startLocalMockServer(
  options: LocalMockServerOptions,
): Promise<RunningMockServer> {
  const port = options.port ?? DEFAULT_PREVIEW_SERVE_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new WireError("INVALID_ARGUMENT", `Invalid --port '${port}'`);
  }

  const compiled: Array<{
    endpoint: EndpointMockSet;
    regex: RegExp;
    staticCount: number;
    segmentCount: number;
    index: number;
  }> = options.bundle.endpoints
    .map((endpoint, index) => {
      const spec = routeSpecificity(endpoint.path);
      return {
        endpoint,
        regex: compilePathRegex(endpoint.path),
        staticCount: spec.staticCount,
        segmentCount: spec.segmentCount,
        index,
      };
    })
    .sort((a, b) => {
      if (b.staticCount !== a.staticCount) return b.staticCount - a.staticCount;
      if (b.segmentCount !== a.segmentCount) return b.segmentCount - a.segmentCount;
      return a.index - b.index;
    });

  const server = http.createServer((req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "BAD_REQUEST", message: "Malformed request URL" }));
      return;
    }
    const pathname = parsedUrl.pathname;

    const reqOrigin = req.headers.origin;
    if (reqOrigin) {
      let allowOrigin = false;
      if (reqOrigin === "null") {
        allowOrigin = true;
      } else {
        try {
          const parsedOrigin = new URL(reqOrigin);
          if (
            (parsedOrigin.protocol === "http:" || parsedOrigin.protocol === "https:") &&
            isLoopbackHost(parsedOrigin.hostname)
          ) {
            allowOrigin = true;
          }
        } catch {
          allowOrigin = false;
        }
      }
      if (allowOrigin) {
        res.setHeader("Access-Control-Allow-Origin", reqOrigin);
        res.setHeader("Vary", "Origin");
      }
    }
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Prefer");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS");
    if (method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }

    if (options.previewHtml && method === "GET" && (pathname === "/" || pathname === "/preview.html")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(options.previewHtml);
      return;
    }

    const matched = compiled.find(
      (entry) =>
        (entry.endpoint.method === method ||
          (method === "HEAD" && entry.endpoint.method === "GET")) &&
        entry.regex.test(pathname),
    );
    if (!matched) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "NOT_FOUND", message: `No mock route for ${method} ${pathname}` }));
      return;
    }

    const preferHeader = String(req.headers.prefer ?? "");
    const preferMatch = /code=(\d{3})/i.exec(preferHeader);
    const preferCode = preferMatch ? Number(preferMatch[1]) : undefined;

    let scenario = matched.endpoint.scenarios[0];
    if (!scenario) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "NO_SCENARIO", message: "Endpoint has no mock scenarios" }));
      return;
    }
    if (preferCode !== undefined) {
      const exact = matched.endpoint.scenarios.find((s) => s.statusCode === preferCode);
      if (exact) {
        scenario = exact;
      } else if (preferCode >= 500) {
        scenario = matched.endpoint.scenarios.find((s) => s.kind === "5xx") ?? scenario;
      } else if (preferCode >= 400) {
        scenario = matched.endpoint.scenarios.find((s) => s.kind === "4xx") ?? scenario;
      }
    }

    const noBodyStatus = scenario.statusCode === 204 || scenario.statusCode === 304;
    if (noBodyStatus) {
      res.writeHead(scenario.statusCode);
      res.end();
      return;
    }

    res.writeHead(scenario.statusCode, { "Content-Type": `${scenario.contentType}; charset=utf-8` });
    if (method === "HEAD") {
      res.end();
      return;
    }
    res.end(JSON.stringify(scenario.body));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address() as { port: number };
  return {
    port: addr.port,
    url: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      const p = new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      server.closeAllConnections?.();
      await p;
    },
  };
}
