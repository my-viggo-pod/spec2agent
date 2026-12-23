import fs from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../../../core/workdir-guard.js";
import { BUILTIN_CONNECTOR_METADATA } from "./metadata-registry.js";
import { isTimestampAtLeast } from "./sync-runner.js";
import type {
  ConnectorCursor,
  ConnectorFetchedItem,
  ConnectorItemMeta,
  ConnectorMetadata,
  StreamingConnector,
} from "./types.js";

const MAX_LOCAL_DIR_FILES = 10_000;
const MAX_LOCAL_FILE_BYTES = 10 * 1024 * 1024;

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
      if (out.length >= MAX_LOCAL_DIR_FILES) break;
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
    const st = await fs.stat(safePath);
    if (!st.isFile()) {
      throw new WireError("INVALID_INPUT", `LocalDirConnector target '${id}' is not a regular file`);
    }
    if (st.size > MAX_LOCAL_FILE_BYTES) {
      throw new WireError(
        "INVALID_INPUT",
        `LocalDirConnector file '${id}' exceeds maximum allowed size (${MAX_LOCAL_FILE_BYTES} bytes)`,
      );
    }
    const content = await fs.readFile(safePath, "utf8");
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
      if (prev[item.id] && isTimestampAtLeast(prev[item.id]!, item.updatedAt)) continue;
      yield await this.fetchItem(item.id);
    }
  }
}
