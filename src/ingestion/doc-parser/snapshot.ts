import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../core/exit-codes.js";

const MAX_PAGE_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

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
 * 以内容哈希命名保存原始网页快照，返回绝对路径
 */
export async function saveSnapshot(workdir: string, bytes: Uint8Array, ext = ".html"): Promise<string> {
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const dir = path.join(workdir, ".api-forge/snapshots");
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, `${hash}${ext}`);
  await fs.writeFile(target, bytes);
  return target;
}

/**
 * 抓取远程 HTML（仅 http/https、15s 超时、10MiB 上限）并留存快照
 */
export async function fetchRemotePage(
  url: string,
  workdir: string,
): Promise<{ snapshotPath: string; finalUrl: string }> {
  if (!isHttpUrl(url)) {
    throw new WireError("INVALID_ARGUMENT", `Only http/https URLs are supported (got '${url}')`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  timer.unref?.();
  try {
    const res = await fetch(url, { redirect: "follow", signal: controller.signal });
    if (!isHttpUrl(res.url || url)) {
      throw new WireError("PERMISSION_DENIED", "Redirect to non-http(s) URL rejected");
    }
    if (!res.ok) {
      throw new WireError("PARSE_FAILED", `Fetch ${url} failed with HTTP ${res.status}`, { retryable: true });
    }
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > MAX_PAGE_BYTES) {
      throw new WireError("INVALID_INPUT", `Remote page exceeds ${MAX_PAGE_BYTES} bytes`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_PAGE_BYTES) {
      throw new WireError("INVALID_INPUT", `Remote page exceeds ${MAX_PAGE_BYTES} bytes`);
    }
    return { snapshotPath: await saveSnapshot(workdir, bytes), finalUrl: res.url || url };
  } catch (err) {
    if (err instanceof WireError) throw err;
    throw new WireError(
      "PARSE_FAILED",
      `Fetch ${url} failed: ${err instanceof Error ? err.message : String(err)}`,
      { retryable: true },
    );
  } finally {
    clearTimeout(timer);
  }
}
