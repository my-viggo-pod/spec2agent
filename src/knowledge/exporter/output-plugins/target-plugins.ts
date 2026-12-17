import fs from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../../core/exit-codes.js";
import { isLoopbackHost, validateRemoteHostForSsrf } from "../../../core/network-guard.js";
import { assertWithinWorkdir } from "../../../core/workdir-guard.js";
import { computeContentHash } from "../../../ir/hash.js";
import type { ChunkRecord } from "../../types.js";

export interface PlatformPushOptions {
  readonly baseUrl: string;
  readonly datasetId: string;
  readonly apiToken?: string;
  readonly documentName: string;
  readonly chunks: readonly ChunkRecord[];
  readonly timeoutMs?: number;
}

export interface PlatformPushResult {
  readonly pluginId: "dify" | "ragflow";
  readonly endpoint: string;
  readonly datasetId: string;
  readonly pushedChunks: number;
  readonly statusCode: number;
  readonly remoteBody?: unknown;
}

async function assertSafeTargetUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new WireError("INVALID_ARGUMENT", `Invalid target URL '${rawUrl}'`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WireError("INVALID_ARGUMENT", `Target URL must be http(s): '${rawUrl}'`);
  }
  const allowLoopback =
    process.env.APIFORGE_ALLOW_LOOPBACK_PUSH === "1" || isLoopbackHost(parsed.hostname);
  const verdict = await validateRemoteHostForSsrf(parsed.hostname, { allowLoopback });
  if (!verdict.allowed) {
    throw new WireError("PERMISSION_DENIED", verdict.reason ?? `Blocked target URL '${rawUrl}'`);
  }
  return parsed;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * O06 C3 Dify RAG 平台直推插件（dify #10 延伸）：
 * 将 ApiForge 切分块直接推送至 Dify Dataset API（带 SSRF 防护与 Bearer 认证）
 */
export class DifyOutputPlugin {
  public readonly id = "dify" as const;

  public async push(options: PlatformPushOptions): Promise<PlatformPushResult> {
    const base = await assertSafeTargetUrl(options.baseUrl);
    const safeDataset = encodeURIComponent(options.datasetId);
    const endpoint = `${base.origin}${base.pathname.replace(/\/+$/, "")}/v1/datasets/${safeDataset}/document/create-by-text`;
    const body = {
      name: options.documentName,
      text: options.chunks.map((c) => c.text).join("\n\n---\n\n"),
      indexing_technique: "high_quality",
      process_rule: { mode: "automatic" },
      metadata: {
        source: "api-forge",
        chunkCount: options.chunks.length,
      },
    };

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(options.apiToken ? { authorization: `Bearer ${options.apiToken}` } : {}),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });

    const text = await res.text();
    if (!res.ok) {
      throw new WireError(
        "KB_UNAVAILABLE",
        `Dify push failed (HTTP ${res.status}): ${text.slice(0, 200)}`,
        { retryable: res.status >= 500 || res.status === 429 },
      );
    }

    let remoteBody: unknown = text;
    try {
      remoteBody = JSON.parse(text);
    } catch {
      // 保留文本响应
    }
    return {
      pluginId: this.id,
      endpoint,
      datasetId: options.datasetId,
      pushedChunks: options.chunks.length,
      statusCode: res.status,
      remoteBody,
    };
  }
}

/**
 * O06 C3 RAGFlow 平台直推插件：
 * 将 ApiForge 切分块直接推送至 RAGFlow Dataset API（带 SSRF 防护与 Bearer 认证）
 */
export class RagflowOutputPlugin {
  public readonly id = "ragflow" as const;

  public async push(options: PlatformPushOptions): Promise<PlatformPushResult> {
    const base = await assertSafeTargetUrl(options.baseUrl);
    const safeDataset = encodeURIComponent(options.datasetId);
    const endpoint = `${base.origin}${base.pathname.replace(/\/+$/, "")}/api/v1/datasets/${safeDataset}/documents`;
    const body = {
      name: options.documentName,
      chunks: options.chunks.map((c) => ({
        id: c.id,
        content: c.text,
        chunk_type: c.chunkType,
        keywords: c.hints?.tags ?? [],
      })),
    };

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(options.apiToken ? { authorization: `Bearer ${options.apiToken}` } : {}),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });

    const text = await res.text();
    if (!res.ok) {
      throw new WireError(
        "KB_UNAVAILABLE",
        `RAGFlow push failed (HTTP ${res.status}): ${text.slice(0, 200)}`,
        { retryable: res.status >= 500 || res.status === 429 },
      );
    }

    let remoteBody: unknown = text;
    try {
      remoteBody = JSON.parse(text);
    } catch {
      // 保留文本响应
    }
    return {
      pluginId: this.id,
      endpoint,
      datasetId: options.datasetId,
      pushedChunks: options.chunks.length,
      statusCode: res.status,
      remoteBody,
    };
  }
}

export interface StaticSitePublishOptions {
  readonly title: string;
  readonly outputDir: string;
  readonly workdir: string;
  readonly chunks: readonly ChunkRecord[];
  readonly previewHtml?: string;
}

export interface StaticSitePublishResult {
  readonly pluginId: "static-site";
  readonly outputDir: string;
  readonly indexPath: string;
  readonly manifestPath: string;
  readonly contentHash: string;
}

/**
 * O06 C3 API 文档静态站点发布插件（零外部 CDN，纯离线 HTML + 清单落盘）
 */
export class StaticSitePublishPlugin {
  public readonly id = "static-site" as const;

  public async publish(options: StaticSitePublishOptions): Promise<StaticSitePublishResult> {
    const safeOut = assertWithinWorkdir(options.workdir, options.outputDir);
    await fs.mkdir(safeOut, { recursive: true });

    const html =
      options.previewHtml ??
      [
        "<!doctype html>",
        '<html lang="en">',
        "<head>",
        '<meta charset="utf-8">',
        `<title>${escapeHtml(options.title)}</title>`,
        "<style>body{font-family:system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;line-height:1.6}article{border:1px solid #ddd;border-radius:8px;padding:1rem;margin:1rem 0}pre{white-space:pre-wrap;background:#f6f8fa;padding:.75rem;border-radius:6px}</style>",
        "</head>",
        "<body>",
        `<h1>${escapeHtml(options.title)}</h1>`,
        `<p>Published offline by ApiForge (${options.chunks.length} chunks).</p>`,
        ...options.chunks.map(
          (c) =>
            `<article><h2>${escapeHtml(c.endpoint ?? c.id)} <small>[${escapeHtml(c.chunkType)}]</small></h2><pre>${escapeHtml(c.text)}</pre></article>`,
        ),
        "</body>",
        "</html>",
      ].join("\n");

    const indexPath = path.join(safeOut, "index.html");
    const manifestPath = path.join(safeOut, "site-manifest.json");
    const contentHash = computeContentHash(html);

    await fs.writeFile(indexPath, `${html}\n`, "utf8");
    await fs.writeFile(
      manifestPath,
      `${JSON.stringify(
        {
          schemaVersion: "1.0",
          plugin: this.id,
          title: options.title,
          entry: "index.html",
          chunkCount: options.chunks.length,
          contentHash,
          offlineSelfContained: true,
          publishedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    return {
      pluginId: this.id,
      outputDir: safeOut,
      indexPath,
      manifestPath,
      contentHash,
    };
  }
}
