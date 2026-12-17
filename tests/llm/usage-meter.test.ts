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
  });
});
