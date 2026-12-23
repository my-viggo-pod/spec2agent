import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";
import { exportCanonicalIrJsonSchemas } from "../../src/ir/json-schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

/**
 * 通过 SPEC2AGENT_SPEC_ROOT 定位 foundation/ir-and-seams 规范文件：
 * 归档前读活跃 Change，归档后自动读取 openspec/specs/
 */
function resolveIrSpecPath(): string {
  const specRoot =
    process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
  const activeChangeSpec = path.join(
    specRoot,
    "openspec/changes/define-canonical-ir-and-seams/specs/foundation/ir-and-seams/spec.md",
  );
  if (fs.existsSync(activeChangeSpec)) {
    return activeChangeSpec;
  }
  const mainSpec = path.join(
    specRoot,
    "openspec/specs/foundation/ir-and-seams/spec.md",
  );
  if (fs.existsSync(mainSpec)) {
    return mainSpec;
  }
  throw new Error(
    `Cannot locate foundation/ir-and-seams/spec.md under ${specRoot}`,
  );
}

describe("Canonical IR JSON Schema Spec-Code Parity", () => {
  it.skipIf(!hasSpecRepo())("exports standard JSON Schemas matching foundation/ir-and-seams/spec.md", () => {
    const specText = fs.readFileSync(resolveIrSpecPath(), "utf8");
    const schemas = exportCanonicalIrJsonSchemas();

    // 1. ProvenanceEnvelope 必填字段校验
    const provRequired = schemas.ProvenanceEnvelope.required as string[];
    expect(provRequired).toEqual(
      expect.arrayContaining([
        "artifactId",
        "sourcePath",
        "contentHash",
        "producer",
        "producedAt",
        "pageOrLineRef",
      ]),
    );

    // 2. DocumentIR 必填与 PDF 可选字段校验
    const docRequired = schemas.DocumentIR.required as string[];
    expect(docRequired).toEqual(
      expect.arrayContaining([
        "docId",
        "sourceFormat",
        "classification",
        "sections",
        "provenance",
      ]),
    );
    expect(docRequired).not.toContain("classifyLatencyMs");
    expect(docRequired).not.toContain("pages");

    const docProps = schemas.DocumentIR.properties as Record<string, Record<string, unknown>>;
    const pageItemSchema = (docProps.pages?.items ?? {}) as Record<string, unknown>;
    const pageProps = (pageItemSchema.properties ?? {}) as Record<string, unknown>;
    expect(Object.keys(pageProps)).toEqual(
      expect.arrayContaining([
        "ocrApplied",
        "ocrEngine",
        "confidence",
        "encodingDamaged",
      ]),
    );

    // 3. ApiSpecIR OpenAPI 3.0.3 与调用链扩展字段校验
    const apiProps = schemas.ApiSpecIR.properties as Record<string, Record<string, unknown>>;
    expect(apiProps.openapi?.const ?? (apiProps.openapi?.enum as unknown[] | undefined)?.[0]).toBe(
      "3.0.3",
    );
    const infoProps = (apiProps.info?.properties ?? {}) as Record<string, unknown>;
    expect(Object.keys(infoProps)).toContain("x-provenance");

    const pathItemSchema = apiProps.paths?.additionalProperties as Record<string, unknown>;
    const pathItemProps = (pathItemSchema?.properties ?? {}) as Record<string, Record<string, unknown>>;
    expect(Object.keys(pathItemProps)).toEqual(
      expect.arrayContaining(["summary", "parameters", "$ref", "get", "post"]),
    );
    const opProps = (pathItemProps.get?.properties ?? {}) as Record<string, unknown>;
    expect(Object.keys(opProps)).toEqual(
      expect.arrayContaining(["x-callers", "x-callees", "x-source-ref"]),
    );

    // 验证导出的 DocumentIR JSON Schema 包含 PDF / OCR allOf 条件约束
    const docAllOf = schemas.DocumentIR.allOf as Array<Record<string, unknown>>;
    expect(Array.isArray(docAllOf) && docAllOf.length).toBeGreaterThan(0);
    expect(JSON.stringify(docAllOf)).toContain("classifyLatencyMs");
    expect(Array.isArray(pageItemSchema.allOf)).toBe(true);

    // 4. CallGraphIR 节点必填字段与边关系枚举与 spec.md 一致
    const edgeMatch = specText.match(/`type` in `([A-Z_|]+)`/);
    expect(edgeMatch).not.toBeNull();
    const specEdgeEnum = edgeMatch![1]!.split("|");

    const cgProps = schemas.CallGraphIR.properties as Record<string, Record<string, unknown>>;
    const nodeSchema = (cgProps.nodes?.items ?? {}) as Record<string, unknown>;
    expect(nodeSchema.required as string[]).toEqual(
      expect.arrayContaining([
        "id",
        "qualifiedName",
        "kind",
        "file",
        "line",
        "signature",
      ]),
    );

    const edgeSchema = (cgProps.edges?.items ?? {}) as Record<string, unknown>;
    const edgeProps = (edgeSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
    expect(edgeProps.type?.enum).toEqual(specEdgeEnum);
  });
});
