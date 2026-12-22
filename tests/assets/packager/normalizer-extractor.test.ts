import { describe, expect, it } from "vitest";
import { validateApiSpecIR } from "../../../src/ir/api-spec-ir.js";
import { extractToolsFromApiSpec } from "../../../src/assets/packager/openapi-tool-extractor.js";
import {
  camelToSnake,
  normalizeToolName,
} from "../../../src/assets/packager/tool-name-normalizer.js";

describe("OpenAPI Tool Name Normalizer & Extractor", () => {
  it("normalizes camelCase, enforces <=64 chars, and deduplicates collisions deterministically", () => {
    expect(camelToSnake("WorkflowServiceGetConfiguration")).toBe(
      "workflow_service_get_configuration",
    );

    const used = new Set<string>();
    const longName =
      "WorkflowServiceCreateVeryDetailedEnterpriseConfigurationTemplateWithExtendedMetadataAttributesAndValidationRules";
    const t1 = normalizeToolName({
      rawName: longName,
      httpMethod: "POST",
      usedNames: used,
    });
    const t2 = normalizeToolName({
      rawName: longName,
      httpMethod: "POST",
      usedNames: used,
    });

    expect(t1.length).toBeLessThanOrEqual(64);
    expect(t2.length).toBeLessThanOrEqual(64);
    expect(t1).not.toBe(t2);
  });

  it("merges PathItem parameters and resolves local $ref with cycle guards", () => {
    const spec = validateApiSpecIR({
      openapi: "3.0.3",
      info: { title: "Catalog Service", version: "2.1.0" },
      paths: {
        "/tenants/{tenantId}/nodes": {
          parameters: [
            {
              name: "tenantId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          post: {
            operationId: "createNode",
            summary: "Create graph node",
            "x-source-ref": "src/nodes.ts:L42",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/TreeNode" },
                },
              },
            },
            responses: { "201": { description: "Created" } },
          },
        },
      },
      components: {
        schemas: {
          TreeNode: {
            type: "object",
            properties: {
              id: { type: "string" },
              parent: { $ref: "#/components/schemas/TreeNode" },
            },
          },
        },
      },
    });

    const tools = extractToolsFromApiSpec(spec);
    expect(tools).toHaveLength(1);
    const tool = tools[0]!;
    expect(tool.name).toBe("post_new_node");
    expect(tool.inputSchema.properties).toHaveProperty("tenantId");
    expect(tool.inputSchema.properties).toHaveProperty("body");
    expect(tool.inputSchema.required).toEqual(["tenantId", "body"]);
    expect(tool.sourceRef).toBe("src/nodes.ts:L42");
  });
});
