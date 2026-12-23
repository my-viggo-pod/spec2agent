import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";
import { runReadCodePipeline } from "../../src/ingestion/code-intel/read-code-pipeline.js";
import { validateApiSpecIR } from "../../src/ir/api-spec-ir.js";
import { runCapture } from "../helpers-cli.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

describe("TC-02 Python/Go AST & Non-Native Graph Fallback", () => {
  it("extracts Python AST with .pyi stub precedence and FastAPI/Flask route decorators", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc02-py-"));
    tempDirs.push(tmp);
    const svc = path.join(tmp, "py-svc");
    await fs.mkdir(svc, { recursive: true });

    await fs.writeFile(
      path.join(svc, "pets.py"),
      [
        "from typing import Optional",
        "",
        "class Pet:",
        "    id: str",
        "    name: str",
        "    age: int = 0",
        "",
        "@app.get('/pets/{pet_id}')",
        "def get_pet(pet_id, include_owner=False):",
        '    """Fetch pet by id."""',
        "    return {}",
        "",
        "@router.post('/pets')",
        "async def create_pet(payload: Pet) -> Pet:",
        '    """Create a pet record."""',
        "    return payload",
        "",
        "@app.route('/health', methods=['GET', 'HEAD'])",
        "def health() -> dict:",
        "    return {'ok': True}",
      ].join("\n"),
      "utf8",
    );

    // 伴生 .pyi 存根覆盖 get_pet 的强类型签名
    await fs.writeFile(
      path.join(svc, "pets.pyi"),
      [
        "class Pet:",
        "    id: str",
        "    name: str",
        "    age: int = ...",
        "",
        "def get_pet(pet_id: str, include_owner: bool = ...) -> Pet: ...",
      ].join("\n"),
      "utf8",
    );

    const outDir = path.join(tmp, "out");
    const r = await runCapture([
      "read-code",
      "--workdir",
      tmp,
      "--entry",
      svc,
      "--lang",
      "auto",
      "--emit",
      "all",
      "--out-dir",
      outDir,
      "--json",
    ]);

    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.json.data.lang).toBe("python");
    const spec = validateApiSpecIR(r.json.data.apiSpec);
    const pySchemas = spec.components?.schemas as Record<string, unknown> | undefined;
    expect(pySchemas?.Pet).toBeDefined();
    expect(spec.paths["/pets/{pet_id}"]?.get?.operationId).toBe("get_pet");
    // .pyi 优先：pet_id 为 string，include_owner 为 boolean，返回 Pet ref
    const getParams = spec.paths["/pets/{pet_id}"]?.get?.parameters as Array<Record<string, unknown>>;
    expect(getParams.find((p) => p.name === "pet_id")?.schema).toEqual({ type: "string" });
    expect(getParams.find((p) => p.name === "include_owner")?.schema).toEqual({ type: "boolean" });
    expect(spec.paths["/pets"]?.post?.operationId).toBe("create_pet");
    expect(spec.paths["/health"]?.get).toBeDefined();
    expect(spec.paths["/health"]?.head).toBeDefined();
    expect(fsSync.existsSync(path.join(outDir, "openapi.json"))).toBe(true);
    expect(fsSync.existsSync(path.join(outDir, "api.md"))).toBe(true);
  });

  it("extracts Go AST exported structs (JSON tags), functions, and HTTP routes", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc02-go-"));
    tempDirs.push(tmp);
    const svc = path.join(tmp, "go-svc");
    await fs.mkdir(svc, { recursive: true });

    await fs.writeFile(
      path.join(svc, "server.go"),
      [
        "package orders",
        "",
        "// Order represents a customer order.",
        "type Order struct {",
        '	ID     string  `json:"id"`',
        '	Amount float64 `json:"amount"`',
        '	Note   *string `json:"note,omitempty"`',
        '	Secret string  `json:"-"`',
        "}",
        "",
        "// CreateOrder handles POST /v1/orders.",
        "func CreateOrder(body Order) (Order, error) {",
        "	return body, nil",
        "}",
        "",
        "// GetOrder fetches an order by id.",
        "func GetOrder(id string) Order {",
        "	return Order{ID: id}",
        "}",
        "",
        "func RegisterRoutes(r any, mux any) {",
        '	r.POST("/v1/orders", CreateOrder)',
        '	mux.HandleFunc("GET /v1/orders/{id}", GetOrder)',
        "}",
      ].join("\n"),
      "utf8",
    );

    const r = await runCapture([
      "read-code",
      "--workdir",
      tmp,
      "--entry",
      svc,
      "--lang",
      "auto",
      "--json",
    ]);

    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.json.data.lang).toBe("go");
    const spec = validateApiSpecIR(r.json.data.apiSpec);
    const goSchemas = spec.components?.schemas as Record<string, unknown> | undefined;
    const orderSchema = goSchemas?.Order as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    expect(orderSchema?.properties?.id).toEqual({ type: "string" });
    expect(orderSchema?.properties?.amount).toEqual({ type: "number" });
    expect(orderSchema?.properties?.note).toEqual({ type: "string", nullable: true });
    expect(orderSchema?.properties?.Secret).toBeUndefined();
    expect(orderSchema?.required).toEqual(["id", "amount"]);
    expect(spec.paths["/v1/orders"]?.post?.operationId).toBe("CreateOrder");
    expect(spec.paths["/v1/orders/{id}"]?.get?.operationId).toBe("GetOrder");
  });

  it("falls back to codebase-memory-mcp graph with degraded='ast_fallback_graph' for non-native languages", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc02-rs-"));
    tempDirs.push(tmp);
    const rustDir = path.join(tmp, "rust-svc");
    await fs.mkdir(rustDir, { recursive: true });
    await fs.writeFile(
      path.join(rustDir, "main.rs"),
      "pub fn list_items() -> Vec<String> { vec![] }\n",
      "utf8",
    );

    const mcpServerScript = path.join(tmp, "mock-cbm-rust.mjs");
    const serverModUrl = import.meta.resolve("@modelcontextprotocol/server");
    const stdioModUrl = import.meta.resolve("@modelcontextprotocol/server/stdio");
    const projectsOut = `projects: 1  (cols: name root_path branch)\n  rust-svc ${rustDir} main\n`;
    const handlesOut = 'rows: 1  (cols: r.name r.method r.path h.name h.qualified_name h.file_path h.start_line)\n  items GET /api/items list_items main.rs.list_items main.rs "1"\n';

    await fs.writeFile(
      mcpServerScript,
      [
        `import { McpServer, fromJsonSchema } from ${JSON.stringify(serverModUrl)};`,
        `import { serveStdio } from ${JSON.stringify(stdioModUrl)};`,
        "const anyObj = () => fromJsonSchema({ type: 'object', properties: { query: { type: 'string' }, project: { type: 'string' }, repo_path: { type: 'string' }, function_name: { type: 'string' }, direction: { type: 'string' }, depth: { type: 'integer' } }, additionalProperties: true });",
        "await serveStdio(() => {",
        "  const server = new McpServer({ name: 'mock-cbm-rs', version: '0.1.0' });",
        "  server.registerTool('list_projects', { inputSchema: anyObj() }, async () => ({",
        `    content: [{ type: 'text', text: ${JSON.stringify(projectsOut)} }],`,
        "  }));",
        "  server.registerTool('query_graph', { inputSchema: anyObj() }, async (args = {}) => {",
        "    if (String(args.query || '').includes('HANDLES')) {",
        `      return { content: [{ type: 'text', text: ${JSON.stringify(handlesOut)} }] };`,
        "    }",
        `    return { content: [{ type: 'text', text: ${JSON.stringify("rows: 0\n")} }] };`,
        "  });",
        "  server.registerTool('index_repository', { inputSchema: anyObj() }, async () => ({ content: [{ type: 'text', text: 'ok' }] }));",
        `  server.registerTool('trace_path', { inputSchema: anyObj() }, async () => ({ content: [{ type: 'text', text: ${JSON.stringify("rows: 0\n")} }] }));`,
        "  return server;",
        "});",
      ].join("\n"),
      "utf8",
    );

    const res = await runReadCodePipeline({
      entryPath: rustDir,
      workdir: tmp,
      lang: "auto",
      emit: "all",
      withCallGraph: true,
      withMindmap: false,
      cbmCommand: process.execPath,
      cbmArgs: [mcpServerScript],
    });

    expect(res.lang).toBe("other");
    expect(res.degraded).toBe("ast_fallback_graph");
    expect(res.apiSpec.paths["/api/items"]?.get?.description).toBe("待补充参数类型");
    expect(res.callGraph?.edges.some((e) => e.type === "HANDLES")).toBe(true);

    // 通过 CLI 验证 meta.degraded === data.degraded === "ast_fallback_graph"
    const prevBin = process.env.SPEC2AGENT_CBM_BIN;
    process.env.SPEC2AGENT_CBM_BIN = "/nonexistent-cbm";
    try {
      const cliRes = await runCapture([
        "read-code",
        "--workdir",
        tmp,
        "--entry",
        rustDir,
        "--lang",
        "auto",
        "--json",
      ]);
      expect(cliRes.code).toBe(0);
      expect(cliRes.json.data.degraded).toBe("ast_fallback_graph");
      expect(cliRes.json.meta.degraded).toBe("ast_fallback_graph");
    } finally {
      if (prevBin === undefined) delete process.env.SPEC2AGENT_CBM_BIN;
      else process.env.SPEC2AGENT_CBM_BIN = prevBin;
    }
  });

  it.skipIf(!hasSpecRepo())("matches ingestion/code-intelligence spec for Python/Go/fallback (Spec-Code Parity)", async () => {
    const specRoot = process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
    const active = path.join(
      specRoot,
      "openspec/changes/add-code-intel-python-go/specs/ingestion/code-intelligence/spec.md",
    );
    const main = path.join(specRoot, "openspec/specs/ingestion/code-intelligence/spec.md");
    const text = await fs.readFile(fsSync.existsSync(active) ? active : main, "utf8");
    for (const kw of ["ast.parse", ".pyi", "go/parser", "ast_fallback_graph", "python|go|auto|other"]) {
      expect(text).toContain(kw);
    }
  });
});
