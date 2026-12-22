import fs from "node:fs/promises";
import { WireError } from "../../../../core/exit-codes.js";
import { fetchRemotePage, isHttpUrl, saveSnapshot } from "../../snapshot.js";
import { BUILTIN_CONNECTOR_METADATA } from "./metadata-registry.js";
import type {
  Connector,
  ConnectorFetchedItem,
  ConnectorItemMeta,
  ConnectorMetadata,
} from "./types.js";

const MAX_RSS_ITEMS = 500;
const UNDATED_RSS_ISO = "1970-01-01T00:00:00.000Z";

/**
 * 线性扫描提取 XML 块（避免 [\s\S]*? 正则在未闭合标签上的 O(N^2) 回溯 ReDoS）
 */
function extractTagBlocks(xml: string, tagName: string, maxCount: number): string[] {
  const blocks: string[] = [];
  const lower = xml.toLowerCase();
  const openPrefix = `<${tagName}`;
  const closeTag = `</${tagName}>`;
  let cursor = 0;

  while (blocks.length < maxCount && cursor < lower.length) {
    const start = lower.indexOf(openPrefix, cursor);
    if (start < 0) break;
    const afterChar = lower[start + openPrefix.length];
    if (afterChar !== undefined && afterChar !== ">" && !/\s/.test(afterChar) && afterChar !== "/") {
      cursor = start + openPrefix.length;
      continue;
    }
    const openEnd = lower.indexOf(">", start + openPrefix.length);
    if (openEnd < 0) break;
    const closeStart = lower.indexOf(closeTag, openEnd + 1);
    if (closeStart < 0) break;
    blocks.push(xml.slice(openEnd + 1, closeStart));
    cursor = closeStart + closeTag.length;
  }
  return blocks;
}

function extractFirstTagText(block: string, tagNames: readonly string[]): string | undefined {
  for (const tag of tagNames) {
    const found = extractTagBlocks(block, tag, 1)[0];
    if (found !== undefined) {
      const cleaned = found.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/i, "$1").trim();
      if (cleaned.length > 0) return cleaned;
    }
  }
  return undefined;
}

function extractAtomLinkHref(block: string): string | undefined {
  const lower = block.toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const start = lower.indexOf("<link", pos);
    if (start < 0) return undefined;
    const end = lower.indexOf(">", start + 5);
    if (end < 0) return undefined;
    const tag = block.slice(start, end + 1);
    const m = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (m?.[1]?.trim()) return m[1].trim();
    pos = end + 1;
  }
  return undefined;
}

/**
 * 内置在线 URL 连接器：复用 SSRF 校验 fetchRemotePage 并持久化网页快照（供 F15 snapshotUrl 溯源）
 */
export class WebUrlConnector implements Connector {
  public readonly id = "web-url";
  public readonly metadata: ConnectorMetadata = BUILTIN_CONNECTOR_METADATA.find(
    (m) => m.id === "web-url",
  )!;

  public constructor(
    private readonly urls: readonly string[],
    private readonly workdir: string,
  ) {
    for (const u of urls) {
      if (!isHttpUrl(u)) {
        throw new WireError("INVALID_ARGUMENT", `WebUrlConnector requires http(s) URL: '${u}'`);
      }
    }
  }

  public async listItems(): Promise<readonly ConnectorItemMeta[]> {
    const now = new Date().toISOString();
    return this.urls.map((u) => ({
      id: u,
      title: u,
      updatedAt: now,
      sourceUri: u,
    }));
  }

  public async fetchItem(id: string): Promise<ConnectorFetchedItem> {
    const fetched = await fetchRemotePage(id, this.workdir);
    const content = await fs.readFile(fetched.snapshotPath, "utf8");
    return {
      id,
      title: fetched.finalUrl,
      updatedAt: new Date().toISOString(),
      sourceUri: fetched.finalUrl,
      content,
      mimeType: "text/html",
      snapshotPath: fetched.snapshotPath,
    };
  }
}

/**
 * 内置 RSS/Atom 源连接器：拉取并持久化原始快照，同时线性解析 <item>/<entry> 列表
 */
export class RssFeedConnector implements Connector {
  public readonly id = "rss";
  public readonly metadata: ConnectorMetadata = BUILTIN_CONNECTOR_METADATA.find(
    (m) => m.id === "rss",
  )!;
  private cachedEntries = new Map<
    string,
    {
      readonly id: string;
      readonly title: string;
      readonly updatedAt: string;
      readonly sourceUri: string;
      readonly content: string;
      readonly rawBlock: string;
    }
  >();

  public constructor(
    private readonly feedUrl: string,
    private readonly workdir: string,
  ) {
    if (!isHttpUrl(feedUrl)) {
      throw new WireError("INVALID_ARGUMENT", `RssFeedConnector requires http(s) URL: '${feedUrl}'`);
    }
  }

  public async listItems(): Promise<readonly ConnectorItemMeta[]> {
    const fetched = await fetchRemotePage(this.feedUrl, this.workdir);
    const xml = await fs.readFile(fetched.snapshotPath, "utf8");
    const items: ConnectorItemMeta[] = [];
    this.cachedEntries.clear();

    const rssBlocks = extractTagBlocks(xml, "item", MAX_RSS_ITEMS);
    const atomBlocks =
      rssBlocks.length < MAX_RSS_ITEMS
        ? extractTagBlocks(xml, "entry", MAX_RSS_ITEMS - rssBlocks.length)
        : [];
    const blocks = [...rssBlocks, ...atomBlocks];

    for (let idx = 0; idx < blocks.length; idx += 1) {
      const block = blocks[idx]!;
      const title = extractFirstTagText(block, ["title"]) ?? `Entry ${idx + 1}`;
      const rawLink = extractAtomLinkHref(block) ?? extractFirstTagText(block, ["link"]);
      const link = rawLink && isHttpUrl(rawLink) ? rawLink : `${this.feedUrl}#item-${idx + 1}`;
      const rawUpdated = extractFirstTagText(block, ["pubdate", "updated", "published"]);
      const parsedMs = rawUpdated ? Date.parse(rawUpdated) : Number.NaN;
      const iso = Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : UNDATED_RSS_ISO;
      const desc = extractFirstTagText(block, ["description", "summary", "content"]) ?? title;

      this.cachedEntries.set(link, {
        id: link,
        title,
        updatedAt: iso,
        sourceUri: link,
        content: `# ${title}\n\n${desc}\n`,
        rawBlock: block,
      });
      items.push({ id: link, title, updatedAt: iso, sourceUri: link });
    }
    return items;
  }

  public async fetchItem(id: string): Promise<ConnectorFetchedItem> {
    const entry = this.cachedEntries.get(id);
    if (!entry) {
      throw new WireError("INVALID_INPUT", `RSS item '${id}' not found; call listItems() first`);
    }
    const itemSnapshot = await saveSnapshot(this.workdir, Buffer.from(entry.rawBlock, "utf8"));
    return {
      id: entry.id,
      title: entry.title,
      updatedAt: entry.updatedAt,
      sourceUri: entry.sourceUri,
      content: entry.content,
      mimeType: "text/markdown",
      snapshotPath: itemSnapshot,
    };
  }
}
