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
  readonly updatedAt: string; // ISO-8601 水位时间戳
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
