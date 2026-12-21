import http from "node:http";
import type { AddressInfo } from "node:net";
import { WireError, redactSecrets } from "../core/exit-codes.js";
import {
  DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE,
  assertSafeBindHost,
  createIpRateLimiter,
  isAllowedLoopbackHeader,
  verifyBearerToken,
} from "../core/http-server-guard.js";
import { isLoopbackHost } from "../core/network-guard.js";
import { runKbQuery, WeightedRrfRetrievalStrategy } from "./retrieval/index.js";
import type { EmbeddingStrategy, RagEngineDriver } from "./types.js";

export const DEFAULT_DIFY_KB_PORT = 3810;
const DEFAULT_RRF_K = 60;
const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

/**
 * 将 RRF 原始分数（上限约 1 / (k + 1) ≈ 0.01639）归一化到 Dify 期望的 [0, 1] 区间，
 * 避免 Dify 默认 score_threshold=0.5 过滤掉全部高相关命中；已处于 (1/(k+1), 1] 区间的分数保持不变。
 */
export function normalizeDifyScore(rawScore: number, rrfK = DEFAULT_RRF_K): number {
  if (!Number.isFinite(rawScore) || rawScore <= 0) return 0;
  if (rawScore >= 1) return 1;
  const rrfCeiling = 1 / (rrfK + 1);
  if (rawScore <= rrfCeiling + 1e-6) {
    return Math.min(1, Number((rawScore * (rrfK + 1)).toFixed(6)));
  }
  return Number(rawScore.toFixed(6));
}

export interface DifyExternalKbServerOptions {
  readonly driver: RagEngineDriver;
  readonly embedding: EmbeddingStrategy;
  readonly authToken: string;
  readonly host?: string;
  readonly port?: number;
  readonly allowNonLoopback?: boolean;
  readonly rateLimitPerMinute?: number;
}

export interface DifyExternalKbServerHandle {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  close(): Promise<void>;
}

interface DifyRetrievalRequest {
  readonly knowledge_id?: unknown;
  readonly query?: unknown;
  readonly retrieval_setting?: {
    readonly top_k?: unknown;
    readonly score_threshold?: unknown;
  };
}

class BodyLimitError extends Error {
  public readonly statusCode = 413;
  public constructor(message: string) {
    super(message);
  }
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let rejected = false;
    req.on("data", (chunk: Buffer) => {
      if (rejected) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejected = true;
        reject(new BodyLimitError("Request body exceeds 1 MiB limit"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (rejected) return;
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text.length > 0 ? JSON.parse(text) : {});
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    req.on("error", (err) => {
      if (!rejected) {
        rejected = true;
        reject(err);
      }
    });
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function formatHostForUrl(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

/**
 * 启动兼容 Dify External Knowledge Base 协议的本地环回检索服务（POST /retrieval + 常量时间 Bearer 鉴权 + 限流 + DNS Rebinding 防护 + 单域隔离）
 */
export async function startDifyExternalKbServer(
  options: DifyExternalKbServerOptions,
): Promise<DifyExternalKbServerHandle> {
  const token = options.authToken.trim();
  if (!token) {
    throw new WireError(
      "AUTH_REQUIRED",
      "Dify External KB server requires --auth-token or APIFORGE_DIFY_KB_TOKEN",
    );
  }
  const host = assertSafeBindHost(
    options.host ?? "127.0.0.1",
    options.allowNonLoopback === true,
    "Dify External KB server",
  );
  const enforceLoopbackHeaders = isLoopbackHost(host);
  const requestedPort = options.port ?? DEFAULT_DIFY_KB_PORT;
  const rateLimiter = createIpRateLimiter(
    options.rateLimitPerMinute ?? DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE,
  );

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    const pathname = (req.url ?? "/").split("?")[0] ?? "/";

    if (
      enforceLoopbackHeaders &&
      (!isAllowedLoopbackHeader(req.headers.host) || !isAllowedLoopbackHeader(req.headers.origin))
    ) {
      sendJson(res, 403, {
        error_code: 1003,
        error_msg: "Forbidden: non-loopback Host or Origin header",
      });
      return;
    }

    if (method === "GET" && pathname === "/health") {
      sendJson(res, 200, {
        status: "ok",
        service: "api-forge-dify-kb",
        driver: options.driver.id,
      });
      return;
    }

    if (method === "POST" && pathname === "/retrieval") {
      const clientIp = req.socket.remoteAddress ?? "unknown";
      if (!rateLimiter.allow(clientIp)) {
        sendJson(res, 429, {
          error_code: 1004,
          error_msg: "Rate limit exceeded",
        });
        return;
      }

      if (!verifyBearerToken(req.headers.authorization, token)) {
        sendJson(res, 401, {
          error_code: 1002,
          error_msg: "Authorization failed",
        });
        return;
      }

      let body: DifyRetrievalRequest;
      try {
        const parsed = await readJsonBody(req);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Body must be a JSON object");
        }
        body = parsed as DifyRetrievalRequest;
      } catch (err) {
        if (err instanceof BodyLimitError) {
          sendJson(res, 413, {
            error_code: 1001,
            error_msg: err.message,
          });
          return;
        }
        sendJson(res, 400, {
          error_code: 1001,
          error_msg: `Invalid request JSON: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
        });
        return;
      }

      const knowledgeId = typeof body.knowledge_id === "string" ? body.knowledge_id.trim() : "";
      const query = typeof body.query === "string" ? body.query.trim() : "";
      if (!knowledgeId || !query) {
        sendJson(res, 400, {
          error_code: 1001,
          error_msg: "Missing required 'knowledge_id' or 'query'",
        });
        return;
      }

      const rawTopK = body.retrieval_setting?.top_k;
      const topK =
        typeof rawTopK === "number" && Number.isFinite(rawTopK) && rawTopK > 0
          ? Math.min(Math.floor(rawTopK), 50)
          : 5;
      const rawThreshold = body.retrieval_setting?.score_threshold;
      const scoreThreshold =
        typeof rawThreshold === "number" && Number.isFinite(rawThreshold) ? rawThreshold : 0;

      try {
        const result = await runKbQuery({
          driver: options.driver,
          embedding: options.embedding,
          strategy: new WeightedRrfRetrievalStrategy(),
          query,
          domain: knowledgeId,
          topK,
        });

        const records = result.hits
          .map((hit) => ({
            hit,
            score: normalizeDifyScore(hit.score),
          }))
          .filter(({ score }) => score >= scoreThreshold)
          .map(({ hit, score }) => ({
            content: hit.text,
            score,
            title: `${hit.citation.source}#${hit.citation.ref}`,
            metadata: {
              domain: knowledgeId,
              chunkId: hit.chunkId,
              chunkType: hit.chunkType,
              source: hit.citation.source,
              ref: hit.citation.ref,
              docId: hit.docId,
            },
          }));

        sendJson(res, 200, { records });
      } catch (err) {
        if (err instanceof WireError && err.code === "KB_UNAVAILABLE") {
          sendJson(res, 404, {
            error_code: 2002,
            error_msg: `Knowledge base '${knowledgeId}' not found`,
          });
          return;
        }
        const isClientErr =
          err instanceof WireError &&
          (err.code === "INVALID_ARGUMENT" || err.code === "INVALID_INPUT");
        sendJson(res, isClientErr ? 400 : 500, {
          error_code: isClientErr ? 1001 : 2001,
          error_msg: isClientErr
            ? redactSecrets(err.message)
            : "Internal retrieval error",
        });
      }
      return;
    }

    sendJson(res, 404, {
      error_code: 404,
      error_msg: `Not found: ${method} ${pathname}`,
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const boundPort = addr.port;
  return {
    url: `http://${formatHostForUrl(host)}:${boundPort}`,
    host,
    port: boundPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
