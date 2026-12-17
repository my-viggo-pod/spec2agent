import fs from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../../core/workdir-guard.js";
import { fetchRemotePage, isHttpUrl, saveSnapshot } from "../snapshot.js";

export type ConnectorAuthKind = "none" | "token" | "oauth2";

export interface ConnectorMetadata {
  readonly id: string;
  readonly displayName: string;
  readonly authKind: ConnectorAuthKind;
  readonly supportsStreaming: boolean;
  readonly supportsIncrementalCursor: boolean;
  readonly oauth2?: {
    readonly authorizeUrl: string;
    readonly tokenUrl: string;
    readonly scopes: readonly string[];
  };
}

export interface ConnectorItemMeta {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string; // ISO-8601 水位时间戳（ContentUpdatedAt）
  readonly sourceUri?: string;
}

export interface ConnectorFetchedItem extends ConnectorItemMeta {
  readonly content: string;
  readonly mimeType: string;
  readonly snapshotPath?: string;
}

export interface ConnectorCursor {
  readonly lastSyncTime?: string;
  readonly knownIds?: readonly string[];
  readonly itemUpdatedAt?: Readonly<Record<string, string>>;
}

export interface Connector {
  readonly id: string;
  readonly metadata: ConnectorMetadata;
  listItems(cursor?: ConnectorCursor): Promise<readonly ConnectorItemMeta[]>;
  fetchItem(id: string): Promise<ConnectorFetchedItem>;
}

export interface StreamingConnector extends Connector {
  streamItems(cursor?: ConnectorCursor): AsyncIterable<ConnectorFetchedItem>;
}

export interface ConnectorSyncError {
  readonly itemId: string;
  readonly message: string;
}

export interface ConnectorSyncReport {
  readonly connectorId: string;
  readonly sourceKey: string;
  readonly syncedItems: readonly ConnectorFetchedItem[];
  readonly skippedIds: readonly string[];
  readonly deletedIds: readonly string[];
  readonly partialErrors: readonly ConnectorSyncError[];
  readonly nextCursor: ConnectorCursor;
}

const BUILTIN_CONNECTOR_METADATA: readonly ConnectorMetadata[] = [
  {
    id: "feishu",
    displayName: "Feishu Docs",
    authKind: "oauth2",
    supportsStreaming: true,
    supportsIncrementalCursor: true,
    oauth2: {
      authorizeUrl: "https://open.feishu.cn/open-apis/authen/v1/authorize",
      tokenUrl: "https://open.feishu.cn/open-apis/authen/v1/oidc/access_token",
      scopes: ["docx:document:readonly", "wiki:wiki:readonly"],
    },
  },
  {
    id: "lark",
    displayName: "Lark Docs",
    authKind: "oauth2",
    supportsStreaming: true,
    supportsIncrementalCursor: true,
    oauth2: {
      authorizeUrl: "https://open.larksuite.com/open-apis/authen/v1/authorize",
      tokenUrl: "https://open.larksuite.com/open-apis/authen/v1/oidc/access_token",
      scopes: ["docx:document:readonly"],
    },
  },
  {
    id: "gitlab",
    displayName: "GitLab Repository & Wiki",
    authKind: "oauth2",
    supportsStreaming: true,
    supportsIncrementalCursor: true,
    oauth2: {
      authorizeUrl: "https://gitlab.com/oauth/authorize",
      tokenUrl: "https://gitlab.com/oauth/token",
      scopes: ["read_api", "read_repository"],
    },
  },
  {
    id: "notion",
    displayName: "Notion Workspace",
    authKind: "oauth2",
    supportsStreaming: true,
    supportsIncrementalCursor: true,
    oauth2: {
      authorizeUrl: "https://api.notion.com/v1/oauth/authorize",
      tokenUrl: "https://api.notion.com/v1/oauth/token",
      scopes: ["read_content"],
    },
  },
  {
    id: "yuque",
    displayName: "Yuque Knowledge Base",
    authKind: "token",
    supportsStreaming: true,
    supportsIncrementalCursor: true,
  },
  {
    id: "rss",
    displayName: "RSS / Atom Feed",
    authKind: "none",
    supportsStreaming: false,
    supportsIncrementalCursor: true,
  },
  {
    id: "git",
    displayName: "Git Repository",
    authKind: "token",
    supportsStreaming: true,
    supportsIncrementalCursor: true,
  },
  {
    id: "web-url",
    displayName: "Online API Documentation URL",
    authKind: "none",
    supportsStreaming: false,
    supportsIncrementalCursor: true,
  },
  {
    id: "local-dir",
    displayName: "Local Directory Source",
    authKind: "none",
    supportsStreaming: true,
    supportsIncrementalCursor: true,
  },
];

/**
 * WeKnora #11 声明式连接器元数据注册表（覆盖 Feishu/Lark/GitLab/Notion/Yuque/RSS/Git/WebURL/LocalDir）
 */
export class ConnectorMetadataRegistry {
  private readonly items = new Map<string, ConnectorMetadata>();

  public constructor() {
    for (const meta of BUILTIN_CONNECTOR_METADATA) {
      this.items.set(meta.id, meta);
    }
  }

  public register(meta: ConnectorMetadata): void {
    this.items.set(meta.id, meta);
  }

  public get(id: string): ConnectorMetadata | undefined {
    return this.items.get(id);
  }

  public list(): readonly ConnectorMetadata[] {
    return [...this.items.values()];
  }
}

/**
 * 增量同步调度器（WeKnora #11 蓝本）：
 * 重叠守卫（防并发重入）+ lastSyncTime/contentUpdatedAt 增量跳过 + 删除检测 + 部分失败错误契约
 */
export class ConnectorSyncRunner {
  private readonly activeKeys = new Set<string>();

  public async runIncrementalSync(options: {
    readonly connector: Connector;
    readonly sourceKey: string;
    readonly cursor?: ConnectorCursor;
    readonly now?: () => Date;
  }): Promise<ConnectorSyncReport> {
    const lockKey = `${options.connector.id}::${options.sourceKey}`;
    if (this.activeKeys.has(lockKey)) {
      throw new WireError(
        "INVALID_ARGUMENT",
        `Concurrent sync already in progress for connector '${lockKey}'`,
        { retryable: true, hint: "Wait for the active connector sync run to finish" },
      );
    }

    this.activeKeys.add(lockKey);
    try {
      const prevCursor = options.cursor ?? {};
      const prevUpdatedMap = prevCursor.itemUpdatedAt ?? {};
      const prevKnown = new Set(prevCursor.knownIds ?? []);

      const listed = await options.connector.listItems(prevCursor);
      const currentIds = new Set<string>();
      const nextUpdatedMap: Record<string, string> = {};
      const syncedItems: ConnectorFetchedItem[] = [];
      const skippedIds: string[] = [];
      const partialErrors: ConnectorSyncError[] = [];

      for (const item of listed) {
        currentIds.add(item.id);
        const prevTs = prevUpdatedMap[item.id];
        if (prevTs && prevTs >= item.updatedAt) {
          skippedIds.push(item.id);
          nextUpdatedMap[item.id] = prevTs;
          continue;
        }
        try {
          const fetched = await options.connector.fetchItem(item.id);
          syncedItems.push(fetched);
          nextUpdatedMap[item.id] = fetched.updatedAt;
        } catch (err) {
          // 部分同步错误契约：单条失败记录在 partialErrors，不中断其余条目
          partialErrors.push({
            itemId: item.id,
            message: err instanceof Error ? err.message : String(err),
          });
          if (prevTs) {
            nextUpdatedMap[item.id] = prevTs;
          }
        }
      }

      const deletedIds = [...prevKnown].filter((id) => !currentIds.has(id)).sort();
      const syncNow = (options.now ?? (() => new Date()))().toISOString();

      return {
        connectorId: options.connector.id,
        sourceKey: options.sourceKey,
        syncedItems,
        skippedIds,
        deletedIds,
        partialErrors,
        nextCursor: {
          lastSyncTime: syncNow,
          knownIds: [...currentIds].sort(),
          itemUpdatedAt: nextUpdatedMap,
        },
      };
    } finally {
      this.activeKeys.delete(lockKey);
    }
  }
}

/**
 * 内置本地目录 StreamingConnector（受 workdir 隔离约束）
 */
export class LocalDirConnector implements StreamingConnector {
  public readonly id = "local-dir";
  public readonly metadata: ConnectorMetadata = BUILTIN_CONNECTOR_METADATA.find(
    (m) => m.id === "local-dir",
  )!;
  private readonly safeRoot: string;

  public constructor(rootDir: string, workdir: string) {
    this.safeRoot = assertWithinWorkdir(workdir, rootDir);
  }

  public async listItems(): Promise<readonly ConnectorItemMeta[]> {
    const entries = await fs.readdir(this.safeRoot, { withFileTypes: true });
    const out: ConnectorItemMeta[] = [];
    for (const e of entries) {
      if (!e.isFile()) continue;
      const full = path.join(this.safeRoot, e.name);
      const st = await fs.stat(full);
      out.push({
        id: e.name,
        title: e.name,
        updatedAt: st.mtime.toISOString(),
        sourceUri: `file://${full}`,
      });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  public async fetchItem(id: string): Promise<ConnectorFetchedItem> {
    const safePath = assertWithinWorkdir(this.safeRoot, path.join(this.safeRoot, id));
    const [content, st] = await Promise.all([fs.readFile(safePath, "utf8"), fs.stat(safePath)]);
    return {
      id,
      title: id,
      updatedAt: st.mtime.toISOString(),
      sourceUri: `file://${safePath}`,
      content,
      mimeType: "text/plain",
    };
  }

  public async *streamItems(cursor?: ConnectorCursor): AsyncIterable<ConnectorFetchedItem> {
    const prev = cursor?.itemUpdatedAt ?? {};
    const items = await this.listItems();
    for (const item of items) {
      if (prev[item.id] && prev[item.id]! >= item.updatedAt) continue;
      yield await this.fetchItem(item.id);
    }
  }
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
 * 内置 RSS/Atom 源连接器：拉取并持久化原始快照，同时解析 <item>/<entry> 列表
 */
export class RssFeedConnector implements Connector {
  public readonly id = "rss";
  public readonly metadata: ConnectorMetadata = BUILTIN_CONNECTOR_METADATA.find(
    (m) => m.id === "rss",
  )!;
  private cachedItems = new Map<string, ConnectorFetchedItem>();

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
    this.cachedItems.clear();

    const itemRe = /<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi;
    let idx = 0;
    for (const m of xml.matchAll(itemRe)) {
      const block = m[1] ?? "";
      const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(block)?.[1]?.trim() || `Entry ${idx + 1}`;
      const link =
        /<link[^>]*href="([^"]+)"/i.exec(block)?.[1]?.trim() ||
        /<link[^>]*>([\s\S]*?)<\/link>/i.exec(block)?.[1]?.trim() ||
        `${this.feedUrl}#item-${idx + 1}`;
      const updated =
        /<(?:pubDate|updated)[^>]*>([\s\S]*?)<\/(?:pubDate|updated)>/i.exec(block)?.[1]?.trim() ||
        new Date().toISOString();
      const desc =
        /<(?:description|summary|content)[^>]*>([\s\S]*?)<\/(?:description|summary|content)>/i.exec(
          block,
        )?.[1]?.trim() || title;
      const itemSnapshot = await saveSnapshot(this.workdir, Buffer.from(block, "utf8"));
      const iso = Number.isNaN(Date.parse(updated))
        ? new Date().toISOString()
        : new Date(updated).toISOString();
      const fetchedItem: ConnectorFetchedItem = {
        id: link,
        title,
        updatedAt: iso,
        sourceUri: link,
        content: `# ${title}\n\n${desc}\n`,
        mimeType: "text/markdown",
        snapshotPath: itemSnapshot,
      };
      this.cachedItems.set(link, fetchedItem);
      items.push({ id: link, title, updatedAt: iso, sourceUri: link });
      idx += 1;
    }
    return items;
  }

  public async fetchItem(id: string): Promise<ConnectorFetchedItem> {
    const cached = this.cachedItems.get(id);
    if (!cached) {
      throw new WireError("INVALID_INPUT", `RSS item '${id}' not found; call listItems() first`);
    }
    return cached;
  }
}
