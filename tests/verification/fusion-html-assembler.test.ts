import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fuseDocAndCodeSpecs } from "../../src/ingestion/code-intel/openapi-fusion-engine.js";
import { validateApiSpecIR, type ApiSpecIR } from "../../src/ir/api-spec-ir.js";
import {
  buildFusionPreviewHtml,
  safeJsonForScript,
} from "../../src/verification/fusion-html-assembler.js";
import { DefaultMockGenStrategy } from "../../src/verification/mock-generator.js";
import { runCapture } from "../helpers-cli.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

const DOC_SPEC: ApiSpecIR = validateApiSpecIR({
  openapi: "3.0.3",
  info: { title: "Fusion Demo API", version: "2.0.0" },
  paths: {
    "/orders": {
      get: {
        operationId: "listOrders",
        tags: ["orders"],
        summary: "@zh 查询订单 @en List orders",
        parameters: [
          { name: "limit", in: "query", required: false, schema: { type: "integer" } },
          { name: "legacyFlag", in: "query", required: false, schema: { type: "boolean" } },
        ],
        responses: { "200": { description: "OK" } },
      },
    },
    "/legacy-doc-only": {
      get: {
        operationId: "legacyDocOnly",
        tags: ["legacy"],
        summary: "Only in documentation",
        responses: { "200": { description: "OK" } },
      },
    },
  },
});

const CODE_SPEC: ApiSpecIR = validateApiSpecIR({
  openapi: "3.0.3",
  info: { title: "Code Intelligence API", version: "2.0.0" },
  paths: {
    "/orders": {
      get: {
        operationId: "listOrders",
        tags: ["orders"],
        parameters: [
          { name: "limit", in: "query", required: true, schema: { type: "integer" } },
          { name: "cursor", in: "query", required: false, schema: { type: "string" } },
        ],
        responses: { "200": { description: "OK" } },
        "x-source-ref": "src/orders.ts:L42",
        "x-callers": ["OrderRouter.mount"],
        "x-callees": ["OrderRepo.findMany"],
        "x-apiforge-source": "code-only",
      },
    },
    "/internal/debug": {
      post: {
        operationId: "internalDebug",
        tags: ["internal"],
        summary: "Undocumented debug endpoint",
        responses: { "200": { description: "OK" } },
        "x-source-ref": "src/debug.ts:L10",
        "x-apiforge-source": "code-only",
      },
    },
  },
});

describe("C15 Fusion IR Drift & Zero-CDN Scalar + Markmap HTML Assembler", () => {
  it("fuses doc and code specs with x-apiforge-source and x-apiforge-drift", () => {
    const fused = fuseDocAndCodeSpecs(DOC_SPEC, CODE_SPEC);

    const ordersGet = fused.paths["/orders"]?.get;
    expect(ordersGet?.["x-apiforge-source"]).toBe("fused");
    expect(ordersGet?.["x-source-ref"]).toBe("src/orders.ts:L42");
    expect(ordersGet?.["x-callers"]).toEqual(["OrderRouter.mount"]);
    expect(ordersGet?.["x-apiforge-drift"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Parameter 'limit' (query) required mismatch"),
        expect.stringContaining("Parameter 'legacyFlag' (query) in doc is missing from code"),
        expect.stringContaining("Parameter 'cursor' (query) in code is undocumented"),
      ]),
    );

    const docOnly = fused.paths["/legacy-doc-only"]?.get;
    expect(docOnly?.["x-apiforge-source"]).toBe("doc-only");
    expect(docOnly?.["x-apiforge-drift"]?.[0]).toContain("not found in code");

    const codeOnly = fused.paths["/internal/debug"]?.post;
    expect(codeOnly?.["x-apiforge-source"]).toBe("code-only");
    expect(codeOnly?.["x-apiforge-drift"]?.[0]).toContain("missing from docs");
  });

  it("assembles zero-CDN 3-tab HTML with Scalar + Markmap, drift badges, and safe script escaping", async () => {
    const fused = fuseDocAndCodeSpecs(DOC_SPEC, CODE_SPEC);
    // 注入恶意 </script> 与 <!-- 载荷验证转义安全性
    const injectedSpec = validateApiSpecIR({
      ...fused,
      info: {
        ...fused.info,
        description: "Attack </script><img src=x onerror=alert(1)> <!-- comment -->",
      },
    });
    const bundle = await new DefaultMockGenStrategy().generate(injectedSpec);
    const result = buildFusionPreviewHtml(injectedSpec, bundle, {
      lang: "zh",
      renderer: "scalar",
      mindmap: {
        content: "Fusion Root",
        children: [{ content: "OrderRouter.mount -> listOrders" }],
      },
    });

    expect(result.renderer).toBe("scalar");
    expect(result.degraded).toBeUndefined();
    expect(result.hasMindmap).toBe(true);
    expect(result.driftSummary).toEqual({
      total: 3,
      docOnly: 1,
      codeOnly: 1,
      fused: 1,
      unknown: 0,
      withDrift: 3,
    });

    // 零外部 CDN / script / link 断言
    expect(result.html).not.toMatch(/<(script|link)\b[^>]+(src|href)=["']https?:\/\//i);
    // 严格 CSP 与 3-Tab Shell
    expect(result.html).toContain("Content-Security-Policy");
    expect(result.html).toContain("API Reference");
    expect(result.html).toContain("CallGraph Mindmap");
    expect(result.html).toContain("Fusion Drift");
    // 融合来源徽章
    expect(result.html).toContain("src-fused");
    expect(result.html).toContain("src-doc-only");
    expect(result.html).toContain("src-code-only");
    // </script> 注入已被转义为 \u003c/script\u003e
    expect(result.html).not.toContain("</script><img src=x onerror=alert(1)>");
    expect(safeJsonForScript({ x: "</script><!--\u2028\u2029" })).not.toContain("</script>");
    expect(safeJsonForScript({ x: "</script><!--\u2028\u2029" })).not.toContain("<!--");
  });

  it("deterministically degrades to basic renderer when local Scalar assets are missing", async () => {
    const fused = fuseDocAndCodeSpecs(DOC_SPEC, CODE_SPEC);
    const bundle = await new DefaultMockGenStrategy().generate(fused);
    const result = buildFusionPreviewHtml(fused, bundle, {
      lang: "zh",
      renderer: "scalar",
      assetsOverride: null,
    });

    expect(result.renderer).toBe("basic");
    expect(result.degraded).toBe("basic-html");
    expect(result.html).not.toMatch(/<(script|link)\b[^>]+(src|href)=["']https?:\/\//i);
    expect(result.html).toContain('data-theme="light"');
  });

  it("supports preview CLI --renderer basic and --mindmap flags", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-c15-cli-"));
    tempDirs.push(tmp);
    const fused = fuseDocAndCodeSpecs(DOC_SPEC, CODE_SPEC);
    const specFile = path.join(tmp, "fused.json");
    const mindmapFile = path.join(tmp, "mindmap.json");
    await fs.writeFile(specFile, JSON.stringify(fused), "utf8");
    await fs.writeFile(
      mindmapFile,
      JSON.stringify({ content: "API Tree", children: [{ content: "Orders" }] }),
      "utf8",
    );

    const scalarRun = await runCapture([
      "preview",
      "--workdir",
      tmp,
      "--input",
      specFile,
      "--mindmap",
      mindmapFile,
      "--renderer",
      "scalar",
      "--output",
      path.join(tmp, "out-scalar"),
      "--json",
    ]);
    expect(scalarRun.code).toBe(0);
    expect(scalarRun.json.data.renderer).toBe("scalar");
    expect(scalarRun.json.data.hasMindmap).toBe(true);
    expect(scalarRun.json.data.driftSummary.fused).toBe(1);

    const basicRun = await runCapture([
      "preview",
      "--workdir",
      tmp,
      "--input",
      specFile,
      "--renderer",
      "basic",
      "--output",
      path.join(tmp, "out-basic"),
      "--json",
    ]);
    expect(basicRun.code).toBe(0);
    expect(basicRun.json.data.renderer).toBe("basic");
    expect(basicRun.json.data.degraded).toBeUndefined();

    const badRenderer = await runCapture([
      "preview",
      "--workdir",
      tmp,
      "--input",
      specFile,
      "--renderer",
      "unknown-engine",
      "--json",
    ]);
    expect(badRenderer.code).toBe(2);
  });
});
