import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApiMindmap } from "../../src/ingestion/code-intel/mindmap-builder.js";
import {
  detectOperationDriftItems,
  fuseDocAndCodeSpecs,
  normalizeRoutePath,
} from "../../src/ingestion/code-intel/openapi-fusion-engine.js";
import { validateApiSpecIR, type ApiSpecIR } from "../../src/ir/api-spec-ir.js";
import {
  buildFusionPreviewHtml,
  loadLocalFusionAssets,
  normalizeExternalMindmap,
  safeJsonForScript,
} from "../../src/verification/fusion-html-assembler.js";
import { DefaultMockGenStrategy } from "../../src/verification/mock-generator.js";
import { runCapture } from "../helpers-cli.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((d) => fs.rm(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })),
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
        "x-spec2agent-source": "code-only",
      },
    },
    "/internal/debug": {
      post: {
        operationId: "internalDebug",
        tags: ["internal"],
        summary: "Undocumented debug endpoint",
        responses: { "200": { description: "OK" } },
        "x-source-ref": "src/debug.ts:L10",
        "x-spec2agent-source": "code-only",
      },
    },
  },
});

describe("C15 / Issue #25 Fusion IR Drift & Zero-CDN Scalar + Interactive SVG HTML Assembler", () => {
  it("normalizes cross-framework route paths (:id, {id:int}, trailing slash) before fusion", () => {
    expect(normalizeRoutePath("/orders/:id/")).toBe("/orders/{id}");
    expect(normalizeRoutePath("/orders/{id:int}/items/:itemId")).toBe(
      "/orders/{id}/items/{itemId}",
    );
    expect(normalizeRoutePath("/")).toBe("/");

    const doc = validateApiSpecIR({
      openapi: "3.0.3",
      info: { title: "Normalized API", version: "1.0.0" },
      paths: {
        "/orders/{id}": {
          post: {
            operationId: "updateOrder",
            parameters: [
              { name: "id", in: "path", required: true, schema: { type: "integer" } },
            ],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["amount"],
                    properties: {
                      amount: { type: "number" },
                      note: { type: "string" },
                    },
                  },
                },
              },
            },
            responses: {
              "200": {
                description: "OK",
                content: { "application/json": { schema: { type: "object" } } },
              },
            },
          },
        },
      },
    });
    const code = validateApiSpecIR({
      openapi: "3.0.3",
      info: { title: "Code API", version: "1.0.0" },
      paths: {
        "/orders/:id/": {
          post: {
            operationId: "updateOrder",
            parameters: [
              { name: "id", in: "path", required: true, schema: { type: "string" } },
            ],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["amount", "currency"],
                    properties: {
                      amount: { type: "string" },
                      currency: { type: "string" },
                    },
                  },
                },
              },
            },
            responses: {
              "200": {
                description: "OK",
                content: { "application/json": { schema: { type: "array" } } },
              },
            },
            "x-source-ref": "routes.ts:L12",
          },
        },
      },
    });

    const fused = fuseDocAndCodeSpecs(doc, code);
    expect(Object.keys(fused.paths)).toEqual(["/orders/{id}"]);
    const op = fused.paths["/orders/{id}"]?.post!;
    expect(op["x-spec2agent-source"]).toBe("fused");
    expect(op["x-source-ref"]).toBe("routes.ts:L12");

    const items = detectOperationDriftItems(
      doc.paths["/orders/{id}"]!.post!,
      code.paths["/orders/:id/"]!.post!,
    );
    expect(items.some((i) => i.kind === "param-type-mismatch" && i.severity === "breaking")).toBe(true);
    expect(items.some((i) => i.kind === "body-prop-type-mismatch" && i.target === "requestBody.amount")).toBe(true);
    expect(items.some((i) => i.kind === "body-prop-undocumented" && i.target === "requestBody.currency" && i.severity === "breaking")).toBe(true);
    expect(items.some((i) => i.kind === "response-type-mismatch" && i.severity === "breaking")).toBe(true);
  });

  it("fuses doc and code specs with x-spec2agent-source, x-spec2agent-drift, and structured drift-items", () => {
    const fused = fuseDocAndCodeSpecs(DOC_SPEC, CODE_SPEC);

    const ordersGet = fused.paths["/orders"]?.get;
    expect(ordersGet?.["x-spec2agent-source"]).toBe("fused");
    expect(ordersGet?.["x-source-ref"]).toBe("src/orders.ts:L42");
    expect(ordersGet?.["x-callers"]).toEqual(["OrderRouter.mount"]);
    expect(ordersGet?.["x-spec2agent-drift"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Parameter 'limit' (query) required mismatch"),
        expect.stringContaining("Parameter 'legacyFlag' (query) in doc is missing from code"),
        expect.stringContaining("Parameter 'cursor' (query) in code is undocumented"),
      ]),
    );
    expect(ordersGet?.["x-spec2agent-drift-items"]?.length).toBeGreaterThanOrEqual(3);

    const docOnly = fused.paths["/legacy-doc-only"]?.get;
    expect(docOnly?.["x-spec2agent-source"]).toBe("doc-only");
    expect(docOnly?.["x-spec2agent-drift"]?.[0]).toContain("not found in code");

    const codeOnly = fused.paths["/internal/debug"]?.post;
    expect(codeOnly?.["x-spec2agent-source"]).toBe("code-only");
    expect(codeOnly?.["x-spec2agent-drift"]?.[0]).toContain("missing from docs");
  });

  it("unwraps MindmapArtifact.root from buildApiMindmap() and loads full Scalar dist/style.css", () => {
    const fused = fuseDocAndCodeSpecs(DOC_SPEC, CODE_SPEC);
    const artifact = buildApiMindmap(fused);
    const normalized = normalizeExternalMindmap(artifact, "Fallback");
    expect(normalized.content).toContain("Fusion Demo API");
    expect(normalized.children?.length).toBeGreaterThan(0);

    const assets = loadLocalFusionAssets();
    expect(assets?.scalarJs?.length).toBeGreaterThan(10_000);
    // dist/style.css is ~400KB, whereas standalone.css stub is only ~221 bytes
    expect(assets?.scalarCss?.length).toBeGreaterThan(10_000);
  });

  it("assembles zero-CDN 3-tab HTML with Scalar + interactive SVG tree, severity badges, evalSummary, and safe script escaping", async () => {
    const fused = fuseDocAndCodeSpecs(DOC_SPEC, CODE_SPEC);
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
      mindmap: buildApiMindmap(injectedSpec),
      evalSummary: { passed: 12, failed: 0, engine: "pytest" },
    });

    expect(result.renderer).toBe("scalar");
    expect(result.degraded).toBeUndefined();
    expect(result.hasMindmap).toBe(true);
    expect(result.assertionsPassed).toBe(true);
    expect(result.driftSummary).toEqual({
      total: 3,
      docOnly: 1,
      codeOnly: 1,
      fused: 1,
      unknown: 0,
      withDrift: 3,
    });

    expect(result.html).not.toMatch(/<(script|link)\b[^>]+(src|href)=["']https?:\/\//i);
    expect(result.html).toContain("Content-Security-Policy");
    expect(result.html).toContain("API Reference");
    expect(result.html).toContain("CallGraph Mindmap");
    expect(result.html).toContain("Fusion Drift");
    expect(result.html).toContain("renderInteractiveSvgTree");
    expect(result.html).toContain("eval-summary-banner");
    expect(result.html).toContain("sev-breaking");
    expect(result.html).toContain("src-fused");
    expect(result.html).toContain("src-doc-only");
    expect(result.html).toContain("src-code-only");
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

  it("runs end-to-end Doc+Code fusion via read-code --doc-spec --with-mindmap -> preview --mindmap and preview --code-spec", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-issue25-e2e-"));
    tempDirs.push(tmp);

    const routesFile = path.join(tmp, "routes.ts");
    await fs.writeFile(
      routesFile,
      [
        "export function getOrder(id: string, includeItems?: boolean): { id: string } {",
        "  return { id };",
        "}",
        "export function internalHealth(): { ok: boolean } { return { ok: true }; }",
        "const app = { get: (_p: string, _h: unknown) => {} };",
        'app.get("/orders/:id", getOrder);',
        'app.get("/internal/health", internalHealth);',
      ].join("\n"),
      "utf8",
    );

    const docSpecFile = path.join(tmp, "doc-openapi.json");
    await fs.writeFile(
      docSpecFile,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "E2E Orders API", version: "1.0.0" },
        paths: {
          "/orders/{id}": {
            get: {
              operationId: "getOrder",
              summary: "Get order by ID",
              parameters: [
                { name: "id", in: "path", required: true, schema: { type: "integer" } },
              ],
              responses: { "200": { description: "OK" } },
            },
          },
          "/deprecated-doc": {
            get: {
              operationId: "deprecatedDoc",
              summary: "Doc only endpoint",
              responses: { "200": { description: "OK" } },
            },
          },
        },
      }),
      "utf8",
    );

    const fusedOutDir = path.join(tmp, "fused-out");
    const rcRun = await runCapture([
      "read-code",
      "--workdir",
      tmp,
      "--entry",
      routesFile,
      "--doc-spec",
      docSpecFile,
      "--with-mindmap",
      "--no-call-graph",
      "--out-dir",
      fusedOutDir,
      "--json",
    ]);
    expect(rcRun.code).toBe(0);
    expect(rcRun.json.data.fused).toBe(true);
    expect(rcRun.json.data.driftSummary).toMatchObject({
      total: 3,
      fused: 1,
      docOnly: 1,
      codeOnly: 1,
    });

    const evalFile = path.join(tmp, "eval-summary.json");
    await fs.writeFile(evalFile, JSON.stringify({ passed: 3, failed: 0 }), "utf8");

    const previewOut = path.join(tmp, "preview-out");
    const pvRun = await runCapture([
      "preview",
      "--workdir",
      tmp,
      "--input",
      path.join(fusedOutDir, "openapi.json"),
      "--mindmap",
      path.join(fusedOutDir, "mindmap.json"),
      "--eval-summary",
      evalFile,
      "--output",
      previewOut,
      "--json",
    ]);
    expect(pvRun.code).toBe(0);
    expect(pvRun.json.data.assertionsPassed).toBe(true);
    expect(pvRun.json.data.hasMindmap).toBe(true);
    expect(pvRun.json.data.driftSummary.fused).toBe(1);

    const html = await fs.readFile(path.join(previewOut, "preview.html"), "utf8");
    expect(html).toContain("eval-summary-banner");
    expect(html).toContain("/orders/{id}");

    // Also test one-shot `preview --input <doc> --code-spec <code>`
    const codeSpecFile = path.join(tmp, "code-spec.json");
    await fs.writeFile(codeSpecFile, JSON.stringify(CODE_SPEC), "utf8");
    const docSpec2 = path.join(tmp, "doc-spec2.json");
    await fs.writeFile(docSpec2, JSON.stringify(DOC_SPEC), "utf8");
    const oneShotRun = await runCapture([
      "preview",
      "--workdir",
      tmp,
      "--input",
      docSpec2,
      "--code-spec",
      codeSpecFile,
      "--renderer",
      "basic",
      "--output",
      path.join(tmp, "oneshot-out"),
      "--json",
    ]);
    expect(oneShotRun.code).toBe(0);
    expect(oneShotRun.json.data.fused).toBe(true);
    expect(oneShotRun.json.data.driftSummary.fused).toBe(1);
    expect(oneShotRun.json.data.driftSummary.docOnly).toBe(1);
    expect(oneShotRun.json.data.driftSummary.codeOnly).toBe(1);
  });

  it("supports preview CLI --renderer basic and --mindmap flags", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-c15-cli-"));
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
