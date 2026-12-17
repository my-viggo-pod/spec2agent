import { describe, expect, it } from "vitest";
import {
  InMemoryUsageMeterStore,
  calculateEstimatedCost,
} from "../../src/llm/usage-meter.js";

describe("InMemoryUsageMeterStore", () => {
  it("aggregates usage totals by tenant, model, and call count", async () => {
    const store = new InMemoryUsageMeterStore();

    await store.record({
      traceId: "t1",
      operation: "complete",
      providerId: "p1",
      model: "gpt-4o-mini",
      tenant: "local",
      promptTokens: 1000,
      completionTokens: 500,
      estimatedCost: calculateEstimatedCost(1000, 500, {
        inputPer1kTokens: 0.15,
        outputPer1kTokens: 0.6,
        currency: "USD",
      }),
      currency: "USD",
      recordedAt: "2026-12-17T12:00:00Z",
    });

    await store.record({
      traceId: "t2",
      operation: "embed",
      providerId: "p2",
      model: "text-embedding-3-small",
      tenant: "acme",
      promptTokens: 2000,
      completionTokens: 0,
      estimatedCost: 0.04,
      currency: "USD",
      recordedAt: "2026-12-17T12:01:00Z",
    });

    const all = await store.query();
    expect(all.totals).toEqual({
      calls: 2,
      promptTokens: 3000,
      completionTokens: 500,
      totalTokens: 3500,
      estimatedCost: 0.49,
    });
    expect(all.byModel["gpt-4o-mini"]?.calls).toBe(1);
    expect(all.byTenant.acme?.promptTokens).toBe(2000);

    const localOnly = await store.query({ tenant: "local" });
    expect(localOnly.records).toHaveLength(1);
    expect(localOnly.totals.estimatedCost).toBe(0.45);

    const byModel = await store.query({ model: "text-embedding-3-small", providerId: "p2" });
    expect(byModel.records).toHaveLength(1);

    // 原型危险键 ("constructor" / "toString") 聚合安全与 maxEntries 容量淘汰校验
    const capped = new InMemoryUsageMeterStore({ maxEntries: 2 });
    for (const modelName of ["constructor", "toString", "gpt-4o"]) {
      await capped.record({
        traceId: `t-${modelName}`,
        operation: "complete",
        providerId: "p",
        model: modelName,
        tenant: "constructor",
        promptTokens: 10,
        completionTokens: 5,
        recordedAt: "2026-12-17T12:02:00Z",
      });
    }
    const cappedSummary = await capped.query();
    expect(cappedSummary.records).toHaveLength(2);
    const toStringKey = "toString";
    const ctorKey = "constructor";
    expect(cappedSummary.byModel[toStringKey]?.calls).toBe(1);
    expect(cappedSummary.byTenant[ctorKey]?.calls).toBe(2);
    capped.clear();
    expect((await capped.query()).totals.calls).toBe(0);

    expect(calculateEstimatedCost(100, 50)).toBeUndefined();
    expect(calculateEstimatedCost(100, 50, { currency: "USD" })).toBeUndefined();
    expect(calculateEstimatedCost(1000, 0, { inputPer1kTokens: 0.2 })).toBe(0.2);
  });
});
