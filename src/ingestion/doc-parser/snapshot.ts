import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../core/exit-codes.js";
import {
  PinnedResponseSizeError,
  pinnedHttpRequest,
  validateRemoteHostForSsrf,
  type PinnedHttpResponse,
} from "../../core/network-guard.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";

const MAX_PAGE_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const SAFE_SNAPSHOT_EXT_RE = /^\.[a-z0-9]{1,10}$/i;

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

export function isYoutubeUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com");
  } catch {
    return false;
  }
}

/**
 * 以内容哈希命名保存原始网页快照，返回绝对路径（含扩展名校验与 --workdir/symlink 防护）
 */
export async function saveSnapshot(workdir: string, bytes: Uint8Array, ext = ".html"): Promise<string> {
  if (!SAFE_SNAPSHOT_EXT_RE.test(ext)) {
    throw new WireError(
      "INVALID_ARGUMENT",
      `Invalid snapshot extension '${ext}'. Expected /^\\.[a-z0-9]{1,10}$/i`,
    );
  }
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const dir = assertWithinWorkdir(workdir, path.join(workdir, ".spec2agent/snapshots"));
  await fs.mkdir(dir, { recursive: true });
  const target = assertWithinWorkdir(dir, path.join(dir, `${hash}${ext}`));
  await fs.writeFile(target, bytes);
  return target;
}

/**
 * 抓取远程 HTML（仅 http/https、SSRF 主机/DNS/逐跳重定向拦截、15s 超时、10MiB 流式上限）并留存快照
 */
export async function fetchRemotePage(
  url: string,
  workdir: string,
  options: { readonly allowLoopback?: boolean } = {},
): Promise<{ snapshotPath: string; finalUrl: string }> {
  if (!isHttpUrl(url)) {
    throw new WireError("INVALID_ARGUMENT", `Only http/https URLs are supported (got '${url}')`);
  }
  const allowLoopback =
    options.allowLoopback ?? process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH === "1";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  timer.unref?.();
  try {
    let currentUrl = url;
    let res: PinnedHttpResponse | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      let parsed: URL;
      try {
        parsed = new URL(currentUrl);
      } catch {
        throw new WireError("INVALID_ARGUMENT", `Invalid remote URL '${currentUrl}'`);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new WireError("PERMISSION_DENIED", "Redirect to non-http(s) URL rejected");
      }
      const ssrfCheck = await validateRemoteHostForSsrf(parsed.hostname, { allowLoopback });
      if (!ssrfCheck.allowed || !ssrfCheck.resolvedAddress || !ssrfCheck.resolvedFamily) {
        throw new WireError(
          "PERMISSION_DENIED",
          `Blocked SSRF remote target '${currentUrl}': ${ssrfCheck.reason ?? "forbidden host"}`,
          { hint: "Remote fetch blocks cloud metadata, link-local, private, and loopback hosts by default" },
        );
      }

      res = await pinnedHttpRequest({
        url: parsed,
        resolvedAddress: ssrfCheck.resolvedAddress,
        resolvedFamily: ssrfCheck.resolvedFamily,
        method: "GET",
        maxBytes: MAX_PAGE_BYTES,
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const rawLoc = res.headers.location;
        const location = Array.isArray(rawLoc) ? rawLoc[0] : rawLoc;
        if (!location) break;
        if (hop === MAX_REDIRECTS) {
          throw new WireError("PARSE_FAILED", `Too many redirects (>${MAX_REDIRECTS}) fetching ${url}`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      break;
    }

    if (!res) {
      throw new WireError("PARSE_FAILED", `No HTTP response received for ${url}`, { retryable: true });
    }
    if (res.status < 200 || res.status >= 300) {
      throw new WireError("PARSE_FAILED", `Fetch ${currentUrl} failed with HTTP ${res.status}`, { retryable: true });
    }
    return { snapshotPath: await saveSnapshot(workdir, res.body), finalUrl: currentUrl };
  } catch (err) {
    if (err instanceof WireError) throw err;
    if (err instanceof PinnedResponseSizeError) {
      throw new WireError("INVALID_INPUT", `Remote page exceeds ${MAX_PAGE_BYTES} bytes`);
    }
    throw new WireError(
      "PARSE_FAILED",
      `Fetch ${url} failed: ${err instanceof Error ? err.message : String(err)}`,
      { retryable: true },
    );
  } finally {
    clearTimeout(timer);
  }
}
