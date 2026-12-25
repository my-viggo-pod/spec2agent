import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generatePytestSuite } from "../../src/verification/eval-generator.js";
import { DEFAULT_PREVIEW_BASE_URL, type MockBundle } from "../../src/verification/types.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

describe("verification/eval-generator", () => {
  it("generates conftest.py with default baseUrl and per-tag pytest suites covering happy/error/boundary/schema", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-evalgen-"));
    tempDirs.push(tmpDir);

    const bundle: MockBundle = {
      schemaVersion: "1.0",
      apiTitle: "Orders API",
      apiVersion: "1.0.0",
      endpointCount: 1,
      mockSetsPerEndpoint: 3,
      contentHash: "sha256:orders",
      endpoints: [
        {
          operationId: "getOrder",
          method: "GET",
          path: "/v1/orders/{orderId}",
          tag: "orders",
          parameters: [
            {
              name: "orderId",
              in: "path",
              required: true,
              schema: { type: "string" },
              example: "ord-42",
            },
          ],
          scenarios: [
            {
              kind: "200",
              statusCode: 200,
              contentType: "application/json",
              body: { id: "ord-42" },
              source: "example",
              responseSchema: { type: "object", required: ["id"] },
            },
          ],
        },
      ],
    };

    const res = await generatePytestSuite(bundle, {
      outputDir: tmpDir,
      target: "mock",
    });

    expect(res.endpointCount).toBe(1);
    expect(res.testCaseCount).toBe(4);
    expect(res.files).toHaveLength(2);

    const conftest = await fs.readFile(path.join(tmpDir, "conftest.py"), "utf8");
    expect(conftest).toContain(DEFAULT_PREVIEW_BASE_URL);
    expect(conftest).toContain("import pytest");
    expect(conftest).toContain("import jsonschema");

    const testPy = await fs.readFile(path.join(tmpDir, "test_orders.py"), "utf8");
    expect(testPy).toContain("def test_getorder_happy");
    expect(testPy).toContain("def test_getorder_error_4xx");
    expect(testPy).toContain("def test_getorder_boundary");
    expect(testPy).toContain("def test_getorder_schema_contract");
    expect(testPy).toContain("/v1/orders/ord-42");
  });
});
