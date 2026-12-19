import fs from "node:fs/promises";
import path from "node:path";
import { WireError, redactSecrets } from "../../../core/exit-codes.js";
import {
  PinnedResponseSizeError,
  pinnedHttpRequest,
  validateRemoteHostForSsrf,
  type PinnedHttpResponse,
} from "../../../core/network-guard.js";
import { assertPluginsEnabled } from "../../../core/plugin-guard.js";
import { assertWithinWorkdir } from "../../../core/workdir-guard.js";
import { computeContentHash } from "../../../ir/hash.js";
import type { ChunkRecord } from "../../types.js";

const MAX_PUSH_RESPONSE_BYTES = 1 * 1024 * 1024;
const SAFE_DATASET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface PlatformPushOptions {
  readonly baseUrl: string;
  readonly datasetId: string;
  readonly apiToken?: string;
  readonly documentName: string;
  readonly chunks: readonly ChunkRecord[];
  readonly timeoutMs?: number;
  readonly usePlugins?: boolean;
  readonly allowLoopback?: boolean;
}

export interface PlatformPushResult {
  readonly pluginId: "dify" | "ragflow";
  readonly endpoint: string;
  readonly datasetId: string;
  readonly pushedChunks: number;
  readonly statusCode: number;
  readonly remoteBody?: unknown;
}

function validateDatasetId(datasetId: string): string {
  const trimmed = datasetId.trim();
  if (
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("..") ||
    !SAFE_DATASET_ID_RE.test(trimmed)
  ) {
    throw new WireError(
      "INVALID_ARGUMENT",
      `Invalid datasetId '${datasetId}'. Expected /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/ without '..'`,
    );
  }
  return trimmed;
}

interface SafeTargetResolution {
  readonly url: URL;
  readonly resolvedAddress: string;
  readonly resolvedFamily: 4 | 6;
}

async function assertSafeTargetUrl(
  rawUrl: string,
  options: { readonly allowLoopback?: boolean } = {},
): Promise<SafeTargetResolution> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new WireError("INVALID_ARGUMENT", `Invalid target URL '${redactSecrets(rawUrl)}'`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WireError(
      "INVALID_ARGUMENT",
      `Target URL must be http(s): '${redactSecrets(rawUrl)}'`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new WireError(
      "INVALID_ARGUMENT",
      "Embedded credentials in target URL are prohibited; pass --target-token instead",
    );
  }
  const allowLoopback =
    options.allowLoopback === true || process.env.APIFORGE_ALLOW_LOOPBACK_PUSH === "1";
  const verdict = await validateRemoteHostForSsrf(parsed.hostname, { allowLoopback });
  if (!verdict.allowed || !verdict.resolvedAddress || !verdict.resolvedFamily) {
    throw new WireError(
      "PERMISSION_DENIED",
      verdict.reason ?? `Blocked target URL '${redactSecrets(rawUrl)}'`,
    );
  }
  return {
    url: parsed,
    resolvedAddress: verdict.resolvedAddress,
    resolvedFamily: verdict.resolvedFamily,
  };
}

async function pushJsonToPlatform(params: {
  readonly pluginId: "dify" | "ragflow";
  readonly label: string;
  readonly endpoint: string;
  readonly resolvedAddress: string;
  readonly resolvedFamily: 4 | 6;
  readonly datasetId: string;
  readonly apiToken?: string;
  readonly chunkCount: number;
  readonly timeoutMs?: number;
  readonly body: Record<string, unknown>;
}): Promise<PlatformPushResult> {
  const extraSecrets = params.apiToken ? [params.apiToken] : [];
  let res: PinnedHttpResponse;
  try {
    res = await pinnedHttpRequest({
      url: new URL(params.endpoint),
      resolvedAddress: params.resolvedAddress,
      resolvedFamily: params.resolvedFamily,
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(params.apiToken ? { authorization: `Bearer ${params.apiToken}` } : {}),
      },
      body: JSON.stringify(params.body),
      maxBytes: MAX_PUSH_RESPONSE_BYTES,
      signal: AbortSignal.timeout(params.timeoutMs ?? 15_000),
    });
  } catch (err) {
    if (err instanceof PinnedResponseSizeError) {
      throw new WireError(
        "KB_UNAVAILABLE",
        `Upstream response exceeded maximum allowed size (${MAX_PUSH_RESPONSE_BYTES} bytes)`,
        { retryable: false, cause: err },
      );
    }
    const isTimeout =
      err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    const msg = redactSecrets(err instanceof Error ? err.message : String(err), extraSecrets);
    if (isTimeout) {
      throw new WireError("WORKER_TIMEOUT", `${params.label} push timed out: ${msg}`, {
        retryable: true,
        cause: err,
      });
    }
    throw new WireError("KB_UNAVAILABLE", `${params.label} push network error: ${msg}`, {
      retryable: true,
      cause: err,
    });
  }

  if (res.status >= 300 && res.status < 400) {
    throw new WireError(
      "KB_UNAVAILABLE",
      `${params.label} push rejected unexpected redirect (HTTP ${res.status})`,
      { retryable: false },
    );
  }
  const text = Buffer.from(res.body).toString("utf8");
  if (res.status < 200 || res.status >= 300) {
    const safeExcerpt = redactSecrets(text.slice(0, 200), extraSecrets);
    throw new WireError(
      "KB_UNAVAILABLE",
      `${params.label} push failed (HTTP ${res.status}): ${safeExcerpt}`,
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
    pluginId: params.pluginId,
    endpoint: params.endpoint,
    datasetId: params.datasetId,
    pushedChunks: params.chunkCount,
    statusCode: res.status,
    remoteBody,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function assertOfflineSafePreviewHtml(html: string): string {
  if (/<script\b/i.test(html) || /\son[a-z]+\s*=/i.test(html) || /javascript:/i.test(html)) {
    throw new WireError(
      "INVALID_INPUT",
      "Unsafe previewHtml rejected: inline scripts or event handlers are prohibited in offline static site output",
    );
  }
  if (/(?:src|href)\s*=\s*["']\s*(?:https?:|\/\/)/i.test(html)) {
    throw new WireError(
      "INVALID_INPUT",
      "External URL resource reference detected in previewHtml; offline static site must be zero-CDN self-contained",
    );
  }
  return html;
}

/**
 * O06 C3 Dify RAG 平台直推插件（dify #10 延伸）：
 * 将 ApiForge 切分块直接推送至 Dify Dataset API（带 SSRF 防护与 Bearer 认证）
 */
export class DifyOutputPlugin {
  public readonly id = "dify" as const;

  public async push(options: PlatformPushOptions): Promise<PlatformPushResult> {
    assertPluginsEnabled(Boolean(options.usePlugins), "output-plugin:dify");
    const datasetId = validateDatasetId(options.datasetId);
    const target = await assertSafeTargetUrl(options.baseUrl, {
      ...(options.allowLoopback !== undefined ? { allowLoopback: options.allowLoopback } : {}),
    });
    const base = target.url;
    const safeDataset = encodeURIComponent(datasetId);
    const endpoint = `${base.origin}${base.pathname.replace(/\/+$/, "")}/v1/datasets/${safeDataset}/document/create-by-text`;
    return pushJsonToPlatform({
      pluginId: this.id,
      label: "Dify",
      endpoint,
      resolvedAddress: target.resolvedAddress,
      resolvedFamily: target.resolvedFamily,
      datasetId,
      ...(options.apiToken !== undefined ? { apiToken: options.apiToken } : {}),
      chunkCount: options.chunks.length,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      body: {
        name: options.documentName,
        text: options.chunks.map((c) => c.text).join("\n\n---\n\n"),
        indexing_technique: "high_quality",
        process_rule: { mode: "automatic" },
        metadata: {
          source: "api-forge",
          chunkCount: options.chunks.length,
        },
      },
    });
  }
}

/**
 * O06 C3 RAGFlow 平台直推插件：
 * 将 ApiForge 切分块直接推送至 RAGFlow Dataset API（带 SSRF 防护与 Bearer 认证）
 */
export class RagflowOutputPlugin {
  public readonly id = "ragflow" as const;

  public async push(options: PlatformPushOptions): Promise<PlatformPushResult> {
    assertPluginsEnabled(Boolean(options.usePlugins), "output-plugin:ragflow");
    const datasetId = validateDatasetId(options.datasetId);
    const target = await assertSafeTargetUrl(options.baseUrl, {
      ...(options.allowLoopback !== undefined ? { allowLoopback: options.allowLoopback } : {}),
    });
    const base = target.url;
    const safeDataset = encodeURIComponent(datasetId);
    const endpoint = `${base.origin}${base.pathname.replace(/\/+$/, "")}/api/v1/datasets/${safeDataset}/documents`;
    return pushJsonToPlatform({
      pluginId: this.id,
      label: "RAGFlow",
      endpoint,
      resolvedAddress: target.resolvedAddress,
      resolvedFamily: target.resolvedFamily,
      datasetId,
      ...(options.apiToken !== undefined ? { apiToken: options.apiToken } : {}),
      chunkCount: options.chunks.length,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      body: {
        name: options.documentName,
        chunks: options.chunks.map((c) => ({
          id: c.id,
          content: c.text,
          chunk_type: c.chunkType,
          keywords: c.hints?.tags ?? [],
        })),
      },
    });
  }
}

export interface StaticSitePublishOptions {
  readonly title: string;
  readonly outputDir: string;
  readonly workdir: string;
  readonly chunks: readonly ChunkRecord[];
  readonly previewHtml?: string;
  readonly usePlugins?: boolean;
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
    assertPluginsEnabled(Boolean(options.usePlugins), "output-plugin:static-site");
    const safeOut = assertWithinWorkdir(options.workdir, options.outputDir);
    await fs.mkdir(safeOut, { recursive: true });

    const html =
      options.previewHtml !== undefined
        ? assertOfflineSafePreviewHtml(options.previewHtml)
        : [
            "<!doctype html>",
            '<html lang="en">',
            "<head>",
            '<meta charset="utf-8">',
            '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\';">',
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

    const indexPath = assertWithinWorkdir(safeOut, path.join(safeOut, "index.html"));
    const manifestPath = assertWithinWorkdir(safeOut, path.join(safeOut, "site-manifest.json"));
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
