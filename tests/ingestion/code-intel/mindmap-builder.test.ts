import { describe, expect, it } from "vitest";
import { buildApiMindmap } from "../../../src/ingestion/code-intel/mindmap-builder.js";
import type { ApiSpecIR } from "../../../src/ir/api-spec-ir.js";

describe("ingestion/code-intel/mindmap-builder", () => {
  it("builds hierarchical endpoint/caller/callee/schema tree from ApiSpecIR", () => {
    const spec: ApiSpecIR = {
      openapi: "3.0.3",
      info: { title: "Demo API", version: "1.0.0" },
      paths: {
        "/v1/orders": {
          post: {
            operationId: "createOrder",
            "x-source-ref": "src/orders.ts:10",
            "x-callers": ["apiRouter"],
            "x-callees": ["saveOrder"],
            responses: { "201": { description: "Created" } },
          },
        },
      },
      components: {
        schemas: {
          Order: { type: "object" },
        },
      },
    };

    const map = buildApiMindmap(spec);
    expect(map.title).toBe("Demo API");
    expect(map.root.kind).toBe("root");
    expect(map.root.children).toHaveLength(2);
    expect(map.root.children?.[0]?.id).toBe("group:endpoints");
    const ep = map.root.children?.[0]?.children?.[0];
    expect(ep?.label).toBe("POST /v1/orders");
    expect(ep?.children?.map((c) => c.kind)).toEqual(["caller", "callee"]);
    expect(map.root.children?.[1]?.id).toBe("group:schemas");
    expect(map.root.children?.[1]?.children?.[0]?.label).toBe("Order");
  });

  it("handles empty paths and absent components cleanly", () => {
    const emptySpec: ApiSpecIR = {
      openapi: "3.0.3",
      info: { title: "Empty API", version: "0.1.0" },
      paths: {},
    };
    const map = buildApiMindmap(emptySpec);
    expect(map.root.children).toEqual([]);
    expect(map.root.meta?.callGraphNodes).toBe(0);
  });
});
