import type { ConnectorMetadata } from "./types.js";

export const BUILTIN_CONNECTOR_METADATA: readonly ConnectorMetadata[] = [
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
