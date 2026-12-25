import { WireError } from "../../../../core/exit-codes.js";
import type {
  Connector,
  ConnectorCursor,
  ConnectorFetchedItem,
  ConnectorSyncError,
  ConnectorSyncReport,
} from "./types.js";

export function isTimestampAtLeast(prevTs: string, currentTs: string): boolean {
  const prevMs = Date.parse(prevTs);
  const currMs = Date.parse(currentTs);
  if (Number.isFinite(prevMs) && Number.isFinite(currMs)) {
    return prevMs >= currMs;
  }
  return prevTs >= currentTs;
}

/**
 * 增量同步调度器（WeKnora #11 蓝本）：
 * 重叠守卫（防并发重入）+ lastSyncTime/updatedAt 增量跳过 + 删除检测 + 部分失败错误契约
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
      const nextKnownIds = new Set<string>();
      const nextUpdatedMap: Record<string, string> = {};
      const syncedItems: ConnectorFetchedItem[] = [];
      const skippedIds: string[] = [];
      const partialErrors: ConnectorSyncError[] = [];

      for (const item of listed) {
        currentIds.add(item.id);
        const prevTs = prevUpdatedMap[item.id];
        if (prevTs && isTimestampAtLeast(prevTs, item.updatedAt)) {
          skippedIds.push(item.id);
          nextKnownIds.add(item.id);
          nextUpdatedMap[item.id] = prevTs;
          continue;
        }
        try {
          const fetched = await options.connector.fetchItem(item.id);
          syncedItems.push(fetched);
          nextKnownIds.add(item.id);
          nextUpdatedMap[item.id] = fetched.updatedAt;
        } catch (err) {
          // 部分同步错误契约：单条失败记录在 partialErrors，不中断其余条目
          partialErrors.push({
            itemId: item.id,
            message: err instanceof Error ? err.message : String(err),
          });
          if (prevKnown.has(item.id)) {
            nextKnownIds.add(item.id);
          }
          if (prevTs) {
            nextUpdatedMap[item.id] = prevTs;
          }
        }
      }

      const deletedIds = [...prevKnown].filter((id) => !currentIds.has(id)).sort();
      const syncNow = (options.now ?? (() => new Date()))().toISOString();
      // 存在部分失败时不推进 lastSyncTime 水位，避免服务端按游标过滤永久丢失失败条目
      const nextLastSyncTime =
        partialErrors.length > 0 ? prevCursor.lastSyncTime : syncNow;

      return {
        connectorId: options.connector.id,
        sourceKey: options.sourceKey,
        syncedItems,
        skippedIds,
        deletedIds,
        partialErrors,
        nextCursor: {
          ...(nextLastSyncTime !== undefined ? { lastSyncTime: nextLastSyncTime } : {}),
          knownIds: [...nextKnownIds].sort(),
          itemUpdatedAt: nextUpdatedMap,
        },
      };
    } finally {
      this.activeKeys.delete(lockKey);
    }
  }
}
