import type {
  PricingConfig,
  UsageBucket,
  UsageMeterStore,
  UsageQueryFilter,
  UsageRecord,
  UsageSummary,
} from "./contract.js";

function emptyBucket(): UsageBucket {
  return {
    calls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedCost: 0,
  };
}

function accumulateBucket(bucket: UsageBucket, entry: UsageRecord): UsageBucket {
  const total = entry.promptTokens + entry.completionTokens;
  return {
    calls: bucket.calls + 1,
    promptTokens: bucket.promptTokens + entry.promptTokens,
    completionTokens: bucket.completionTokens + entry.completionTokens,
    totalTokens: bucket.totalTokens + total,
    estimatedCost: Number(
      (bucket.estimatedCost + (entry.estimatedCost ?? 0)).toFixed(8),
    ),
  };
}

/**
 * 根据单价配置计算单次调用估算费用（未配置单价返回 undefined）
 */
export function calculateEstimatedCost(
  promptTokens: number,
  completionTokens: number,
  pricing?: PricingConfig,
): number | undefined {
  if (!pricing) return undefined;
  const inCost =
    pricing.inputPer1kTokens !== undefined
      ? (promptTokens / 1000) * pricing.inputPer1kTokens
      : 0;
  const outCost =
    pricing.outputPer1kTokens !== undefined
      ? (completionTokens / 1000) * pricing.outputPer1kTokens
      : 0;
  if (
    pricing.inputPer1kTokens === undefined &&
    pricing.outputPer1kTokens === undefined
  ) {
    return undefined;
  }
  return Number((inCost + outCost).toFixed(8));
}

/**
 * 内存态 UsageMeterStore：供个人层单次调用与会话汇总统计，接口保持异步以无缝切换 3.x SQLite 存储
 */
export class InMemoryUsageMeterStore implements UsageMeterStore {
  private readonly entries: UsageRecord[] = [];

  public async record(entry: UsageRecord): Promise<void> {
    this.entries.push(entry);
  }

  public async query(filter: UsageQueryFilter = {}): Promise<UsageSummary> {
    const filtered = this.entries.filter((entry) => {
      if (filter.tenant !== undefined && entry.tenant !== filter.tenant) {
        return false;
      }
      if (filter.model !== undefined && entry.model !== filter.model) {
        return false;
      }
      if (filter.providerId !== undefined && entry.providerId !== filter.providerId) {
        return false;
      }
      return true;
    });

    let totals = emptyBucket();
    const byModel: Record<string, UsageBucket> = {};
    const byTenant: Record<string, UsageBucket> = {};

    for (const entry of filtered) {
      totals = accumulateBucket(totals, entry);
      byModel[entry.model] = accumulateBucket(
        byModel[entry.model] ?? emptyBucket(),
        entry,
      );
      byTenant[entry.tenant] = accumulateBucket(
        byTenant[entry.tenant] ?? emptyBucket(),
        entry,
      );
    }

    return {
      totals,
      byModel,
      byTenant,
      records: [...filtered],
    };
  }
}
