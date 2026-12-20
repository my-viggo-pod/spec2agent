import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WireError } from "../core/exit-codes.js";
import { runKbQuery, WeightedRrfRetrievalStrategy } from "./retrieval/index.js";
import type { EmbeddingStrategy, RagEngineDriver } from "./types.js";

export const DEFAULT_DIFY_KB_PORT = 3810;
const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

export interface DifyExternalKbServerOptions {
  readonly driver: RagEngineDriver;
  readonly embedding: EmbeddingStrategy;
  readonly authToken: string;
  readonly host?: string;
  readonly port?: number;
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

function verifyBearerToken(headerValue: string | undefined, expectedToken: string): boolean {
  if (!headerValue) return false;
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  if (!match?.[1]) return false;
  const provided = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Request body exceeds 1 MiB limit"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text.length > 0 ? JSON.parse(text) : {});
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

/**
 * 启动兼容 Dify External Knowledge Base 协议的本地环回检索服务（POST /retrieval + Bearer 鉴权 + 单域隔离）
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
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? DEFAULT_DIFY_KB_PORT;

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    const pathname = (req.url ?? "/").split("?")[0] ?? "/";

    if (method === "GET" && pathname === "/health") {
      sendJson(res, 200, {
        status: "ok",
        service: "api-forge-dify-kb",
        driver: options.driver.id,
      });
      return;
    }

    if (method === "POST" && pathname === "/retrieval") {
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
        sendJson(res, 400, {
          error_code: 1001,
          error_msg: `Invalid request JSON: ${err instanceof Error ? err.message : String(err)}`,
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
          .filter((hit) => hit.score >= scoreThreshold)
          .map((hit) => ({
            content: hit.text,
            score: hit.score,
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
        const isClientErr =
          err instanceof WireError &&
          (err.code === "INVALID_ARGUMENT" || err.code === "INVALID_INPUT");
        sendJson(res, isClientErr ? 400 : 500, {
          error_code: isClientErr ? 1001 : 2001,
          error_msg: err instanceof Error ? err.message : String(err),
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
    url: `http://${host}:${boundPort}`,
    host,
    port: boundPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
