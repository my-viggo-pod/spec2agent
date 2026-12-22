import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";
import { DefaultMockGenStrategy } from "../../src/verification/mock-generator.js";
import { startLocalMockServer } from "../../src/verification/mock-server.js";
import { buildOfflinePreviewHtml } from "../../src/verification/preview-builder.js";
import { validateApiSpecIR } from "../../src/ir/api-spec-ir.js";
import { runCapture } from "../helpers-cli.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const tempDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all([
    ...tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
    ...servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))),
  ]);
});

const SAMPLE_SPEC = {
  openapi: "3.0.3" as const,
  info: { title: "Petstore Demo", version: "1.2.0" },
  paths: {
    "/pets": {
      get: {
        operationId: "listPets",
        tags: ["pets"],
        summary: "@zh 查询宠物列表 @en List all pets",
        description: "@en Returns paginated pets",
        parameters: [
          { name: "limit", in: "query", required: false, schema: { type: "integer", default: 10 } },
        ],
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    items: { type: "array", items: { $ref: "#/components/schemas/Pet" } },
                    total: { type: "integer", default: 42 },
                  },
                  required: ["items", "total"],
                },
              },
            },
          },
        },
      },
      post: {
        operationId: "createPet",
        tags: ["pets"],
        summary: "@zh 创建宠物 @en Create a pet",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/Pet" },
            },
          },
        },
        responses: {
          "201": {
            description: "Created",
            content: {
              "application/json": {
                example: { id: "pet-explicit-1", name: "Milo" },
                schema: { $ref: "#/components/schemas/Pet" },
              },
            },
          },
        },
      },
    },
    "/health": {
      get: {
        operationId: "getHealth",
        tags: ["system"],
        summary: "Health probe",
        responses: {
          "200": {
            description: "Healthy",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { status: { type: "string", default: "ok" } },
                  required: ["status"],
                },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Pet: {
        type: "object",
        properties: {
          id: { type: "string", example: "pet-100" },
          name: { type: "string", default: "Buddy" },
          parent: { $ref: "#/components/schemas/Pet" }, // 环引用测试
        },
        required: ["id", "name"],
      },
    },
  },
};

describe("TC-05 Preview, Mock, Eval & Smoke Loop", () => {
  it("generates 3 deterministic mock sets per endpoint with example->default->faker priority and serves 200/4xx/5xx", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc05-mock-"));
    tempDirs.push(tmp);
    const specFile = path.join(tmp, "petstore.json");
    await fs.writeFile(specFile, JSON.stringify(SAMPLE_SPEC), "utf8");

    const r = await runCapture([
      "gen-mock",
      "--workdir",
      tmp,
      "--input",
      specFile,
      "--output",
      path.join(tmp, "mocks"),
      "--json",
    ]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.json.data.endpointCount).toBe(3);
    expect(r.json.data.mockSetsPerEndpoint).toBe(3);
    expect(fsSync.existsSync(path.join(tmp, "mocks/mocks.json"))).toBe(true);

    const createEp = r.json.data.endpoints.find((e: any) => e.operationId === "createPet");
    expect(createEp.scenarios).toHaveLength(3);
    expect(createEp.scenarios[0].source).toBe("example");
    expect(createEp.scenarios[0].body).toEqual({ id: "pet-explicit-1", name: "Milo" });

    const healthEp = r.json.data.endpoints.find((e: any) => e.operationId === "getHealth");
    expect(healthEp.scenarios[0].body).toEqual({ status: "ok" });
    expect(healthEp.scenarios[0].source).toBe("default");

    // 启动 loopback 本地 Mock 服务并验证 200 / 4xx / 5xx 与 /preview.html
    const bundle = await new DefaultMockGenStrategy().generate(validateApiSpecIR(SAMPLE_SPEC));
    const preview = buildOfflinePreviewHtml(bundle, { lang: "zh" });
    const mockSrv = await startLocalMockServer({ bundle, port: 0, previewHtml: preview.html });
    try {
      const htmlRes = await fetch(`${mockSrv.url}/`);
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain("Petstore Demo");

      const okRes = await fetch(`${mockSrv.url}/pets`, { method: "POST" });
      expect(okRes.status).toBe(201);
      expect(await okRes.json()).toEqual({ id: "pet-explicit-1", name: "Milo" });

      const err4 = await fetch(`${mockSrv.url}/pets`, { headers: { Prefer: "code=400" } });
      expect(err4.status).toBe(400);

      const err5 = await fetch(`${mockSrv.url}/pets`, { headers: { Prefer: "code=500" } });
      expect(err5.status).toBe(500);
    } finally {
      await mockSrv.close();
    }
  });

  it("generates single offline preview.html with category.json, @zh/@en fallback, zero CDN, and count assertions", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc05-prev-"));
    tempDirs.push(tmp);
    const specFile = path.join(tmp, "petstore.json");
    const catFile = path.join(tmp, "category.json");
    await fs.writeFile(specFile, JSON.stringify(SAMPLE_SPEC), "utf8");
    await fs.writeFile(
      catFile,
      JSON.stringify({
        groups: {
          animals: { title: "Animal APIs", items: ["pets"] },
          ops: { title: "Ops & Health", items: ["system"] },
        },
      }),
      "utf8",
    );

    const outDir = path.join(tmp, "preview");
    const r = await runCapture([
      "preview",
      "--workdir",
      tmp,
      "--input",
      specFile,
      "--category",
      catFile,
      "--lang",
      "zh",
      "--output",
      outDir,
      "--json",
    ]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.json.data.groupCount).toBe(2);
    expect(r.json.data.endpointCount).toBe(3);
    expect(r.json.data.assertionsPassed).toBe(true);

    const html = await fs.readFile(path.join(outDir, "preview.html"), "utf8");
    expect(html).not.toMatch(/<(script|link)\b[^>]+(src|href)=["']https?:\/\//i);
    expect(html).toContain('data-theme="light"');
    expect(html).toContain("theme-toggle");
    expect(html).toContain("Animal APIs");
    expect(html).toContain("查询宠物列表"); // @zh 优先
    expect(html).toContain("Returns paginated pets"); // 缺 @zh 时回退 @en
  });

  it("generates pytest suite, runs real mock smoke loop to PASS, and blocks live failures after retry limit (exit 6)", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc05-eval-"));
    tempDirs.push(tmp);
    const specFile = path.join(tmp, "petstore.json");
    await fs.writeFile(specFile, JSON.stringify(SAMPLE_SPEC), "utf8");

    // 1. --target live 缺少 --base-url -> INVALID_ARGUMENT (2)
    const noBase = await runCapture([
      "gen-eval",
      "--workdir",
      tmp,
      "--input",
      specFile,
      "--output",
      path.join(tmp, "eval-bad"),
      "--target",
      "live",
      "--json",
    ]);
    expect(noBase.code).toBe(2);
    expect(noBase.stdout).toBe("");

    // 2. --target mock --run-smoke --gate-mode smoke -> 真实 pytest 跑通全部 12 条用例（3 端点 x 4 类）
    const mockDir = path.join(tmp, "eval-mock");
    const okRun = await runCapture([
      "gen-eval",
      "--workdir",
      tmp,
      "--input",
      specFile,
      "--output",
      mockDir,
      "--target",
      "mock",
      "--run-smoke",
      "--gate-mode",
      "smoke",
      "--json",
    ]);
    expect(okRun.code).toBe(0);
    expect(okRun.stderr).toBe("");
    expect(okRun.json.data.testCaseCount).toBe(12);
    expect(okRun.json.data.smoke.passed).toBe(true);
    expect(okRun.json.data.smoke.stages).toEqual(["ingest", "analyze", "smoke"]);
    expect(okRun.json.data.smoke.attempts).toHaveLength(1);
    expect(fsSync.existsSync(path.join(mockDir, "conftest.py"))).toBe(true);
    expect(fsSync.existsSync(path.join(mockDir, "test_pets.py"))).toBe(true);
    expect(fsSync.existsSync(path.join(mockDir, "test_system.py"))).toBe(true);

    // 3. 持续失败的 live 服务 -> 重试 2 次（共 3 轮）后在 --gate-mode smoke 下返回 GATE_BLOCKED (6)
    const failSrv = http.createServer((_req, res) => {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "DOWN" }));
    });
    await new Promise<void>((r) => failSrv.listen(0, "127.0.0.1", r));
    servers.push(failSrv);
    const failUrl = `http://127.0.0.1:${(failSrv.address() as { port: number }).port}`;

    const blockedRun = await runCapture([
      "gen-eval",
      "--workdir",
      tmp,
      "--input",
      specFile,
      "--output",
      path.join(tmp, "eval-live-blocked"),
      "--target",
      "live",
      "--base-url",
      failUrl,
      "--run-smoke",
      "--gate-mode",
      "smoke",
      "--max-retries",
      "2",
      "--json",
    ]);
    expect(blockedRun.code).toBe(6);
    expect(blockedRun.stdout).toBe("");
    expect(blockedRun.json.error.code).toBe("GATE_BLOCKED");
    expect(blockedRun.json.error.message).toContain("3 attempt(s)");

    // 4. 同一失败服务在 --gate-mode off 下不阻断本地试用（退出码 0，报告 passed=false）
    const diagRun = await runCapture([
      "gen-eval",
      "--workdir",
      tmp,
      "--input",
      specFile,
      "--output",
      path.join(tmp, "eval-live-off"),
      "--target",
      "live",
      "--base-url",
      failUrl,
      "--run-smoke",
      "--gate-mode",
      "off",
      "--max-retries",
      "1",
      "--json",
    ]);
    expect(diagRun.code).toBe(0);
    expect(diagRun.json.data.smoke.passed).toBe(false);
    expect(diagRun.json.data.smoke.blocked).toBe(false);
    expect(diagRun.json.data.smoke.attempts).toHaveLength(2);
  });

  it.skipIf(!hasSpecRepo())("matches verification/mock-and-eval spec (Spec-Code Parity)", async () => {
    const specRoot = process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
    const active = path.join(
      specRoot,
      "openspec/changes/add-preview-mock-and-eval/specs/verification/mock-and-eval/spec.md",
    );
    const main = path.join(specRoot, "openspec/specs/verification/mock-and-eval/spec.md");
    const text = await fs.readFile(fsSync.existsSync(main) ? main : active, "utf8");
    for (const kw of ["MockGenStrategy", "preview.html", "preview.serve_port = 4000", "eval.gate_smoke_retries = 2", "GATE_BLOCKED"]) {
      expect(text).toContain(kw);
    }
  });
});
