import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";
import { runCli } from "../../src/cli/main.js";
import { runReadCodePipeline } from "../../src/ingestion/code-intel/read-code-pipeline.js";
import { validateApiSpecIR } from "../../src/ir/api-spec-ir.js";
import { validateCallGraphIR } from "../../src/ir/call-graph-ir.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("TC-02 TypeScript/JS Code Intelligence & Spec-Code Parity", () => {
  it("fuses TS AST with controllable MCP graph server (HANDLES/HTTP_CALLS/IMPLEMENTS + trace_path) and writes mindmap", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-tc02-"));
    tempDirs.push(tmpDir);

    const projectDir = path.join(tmpDir, "sample-app");
    await fs.mkdir(projectDir, { recursive: true });
    await fs.writeFile(
      path.join(projectDir, "orders.ts"),
      [
        "export interface OrderInput { sku: string; qty: number; }",
        "export interface OrderRecord { id: string; sku: string; qty: number; }",
        "/**",
        " * Create a new order.",
        " * @param input Order payload",
        " * @returns Created order record",
        " */",
        "export function createOrder(input: OrderInput): OrderRecord {",
        "  return { id: 'ord-1', sku: input.sku, qty: input.qty };",
        "}",
      ].join("\n"),
      "utf8",
    );

    // 可控本地 stdio MCP 服务端（使用已安装的 @modelcontextprotocol/sdk 响应真实 MCP 协议握手与工具调用）
    const mcpServerScript = path.join(tmpDir, "mock-cbm-mcp.mjs");
    const sdkPath = path.join(
      REPO_ROOT,
      "node_modules/@modelcontextprotocol/sdk/dist/esm/server/index.js",
    );
    const stdioPath = path.join(
      REPO_ROOT,
      "node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js",
    );
    const typesPath = path.join(
      REPO_ROOT,
      "node_modules/@modelcontextprotocol/sdk/dist/esm/types.js",
    );

    await fs.writeFile(
      mcpServerScript,
      [
        `import { Server } from ${JSON.stringify(sdkPath)};`,
        `import { StdioServerTransport } from ${JSON.stringify(stdioPath)};`,
        `import { CallToolRequestSchema, ListToolsRequestSchema } from ${JSON.stringify(typesPath)};`,
        "",
        "const server = new Server({ name: 'mock-cbm', version: '0.1.0' }, { capabilities: { tools: {} } });",
        "let indexed = false;",
        "server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));",
        "server.setRequestHandler(CallToolRequestSchema, async (req) => {",
        "  const { name, arguments: args = {} } = req.params;",
        "  if (name === 'list_projects') {",
        `    const text = indexed ? 'projects: 1  (cols: name root_path branch)\\n  sample-app ' + ${JSON.stringify(projectDir)} + ' main\\n' : 'projects: 0\\n';`,
        "    return { content: [{ type: 'text', text }] };",
        "  }",
        "  if (name === 'index_repository') {",
        "    indexed = true;",
        "    return { content: [{ type: 'text', text: 'indexed sample-app' }] };",
        "  }",
        "  if (name === 'query_graph') {",
        "    const q = String(args.query || '');",
        "    if (q.includes('HANDLES')) {",
        "      return { content: [{ type: 'text', text: 'rows: 1  (cols: r.name r.method r.path h.name h.qualified_name h.file_path h.start_line)\\n  orders POST /v1/orders createOrder orders.ts.createOrder orders.ts \"8\"\\n' }] };",
        "    }",
        "    if (q.includes('HTTP_CALLS')) {",
        "      return { content: [{ type: 'text', text: 'rows: 1  (cols: a.qualified_name a.name b.qualified_name b.name e.method e.url)\\n  orders.ts.createOrder createOrder inventory.reserve reserve POST /internal/reserve\\n' }] };",
        "    }",
        "    if (q.includes('IMPLEMENTS')) {",
        "      return { content: [{ type: 'text', text: 'rows: 1  (cols: c.qualified_name c.name i.qualified_name i.name)\\n  SqlOrderRepo SqlOrderRepo OrderRepository OrderRepository\\n' }] };",
        "    }",
        "  }",
        "  if (name === 'trace_path') {",
        "    return { content: [{ type: 'text', text: 'callees: 1  (cols: qn hop)\\n  inventory.reserve 1\\ncallers: 1  (cols: qn hop)\\n  router.registerOrderRoutes 1\\n' }] };",
        "  }",
        "  return { content: [{ type: 'text', text: 'rows: 0\\n' }] };",
        "});",
        "await server.connect(new StdioServerTransport());",
      ].join("\n"),
      "utf8",
    );

    const outDir = path.join(tmpDir, "out");
    const result = await runReadCodePipeline({
      entryPath: projectDir,
      workdir: tmpDir,
      lang: "ts",
      emit: "all",
      withCallGraph: true,
      withMindmap: true,
      outDir,
      cbmCommand: process.execPath,
      cbmArgs: [mcpServerScript],
    });

    expect(result.degraded).toBeNull();
    expect(result.writtenFiles).toHaveLength(4);
    expect(validateApiSpecIR(result.apiSpec).openapi).toBe("3.0.3");
    const createOp = result.apiSpec.paths["/v1/orders"]?.post;
    expect(createOp?.operationId).toBe("createOrder");
    expect(createOp?.["x-callers"]).toContain("router.registerOrderRoutes");
    expect(createOp?.["x-callees"]).toContain("inventory.reserve");
    expect(createOp?.["x-source-ref"]).toContain("orders.ts:L");

    expect(result.callGraph).toBeDefined();
    const cg = validateCallGraphIR(result.callGraph);
    expect(cg.edges.some((e) => e.type === "HANDLES")).toBe(true);
    expect(cg.edges.some((e) => e.type === "HTTP_CALLS")).toBe(true);
    expect(cg.edges.some((e) => e.type === "IMPLEMENTS")).toBe(true);
    expect(cg.edges.some((e) => e.type === "CALLS")).toBe(true);

    expect(result.mindmap?.root.children?.some((n) => n.id === "group:endpoints")).toBe(
      true,
    );
  });

  it("degrades cleanly to AST-only with meta.degraded = no_call_graph when CBM binary is unreachable", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-tc02-deg-"));
    tempDirs.push(tmpDir);
    const tsFile = path.join(tmpDir, "api.ts");
    await fs.writeFile(
      tsFile,
      [
        "export interface HealthStatus { ok: boolean; }",
        "export function getHealth(): HealthStatus { return { ok: true }; }",
        "const router: any = { get: () => {} };",
        "router.get('/health', getHealth);",
      ].join("\n"),
      "utf8",
    );

    const prevBin = process.env.APIFORGE_CBM_BIN;
    process.env.APIFORGE_CBM_BIN = path.join(tmpDir, "nonexistent-cbm-mcp");
    let stdout = "";
    let stderr = "";
    try {
      const code = await runCli(
        [
          "read-code",
          "--workdir",
          tmpDir,
          "--entry",
          tsFile,
          "--with-call-graph",
          "--with-mindmap",
          "--out-dir",
          path.join(tmpDir, "out"),
          "--json",
        ],
        {
          stdout: { write: (c) => ((stdout += String(c)), true) },
          stderr: { write: (c) => ((stderr += String(c)), true) },
        },
      );
      expect(code).toBe(0);
      expect(stderr).toBe("");
      const envelope = JSON.parse(stdout);
      expect(envelope.ok).toBe(true);
      expect(envelope.data.degraded).toBe("no_call_graph");
      expect(envelope.meta.degraded).toBe("no_call_graph");
      expect(envelope.data.apiSpec.paths["/health"]?.get?.operationId).toBe("getHealth");
    } finally {
      if (prevBin === undefined) delete process.env.APIFORGE_CBM_BIN;
      else process.env.APIFORGE_CBM_BIN = prevBin;
    }
  });

  it.skipIf(!hasSpecRepo())("matches ingestion/code-intelligence spec (Spec-Code Parity)", async () => {
    const specRoot =
      process.env.APIFORGE_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
    const active = path.join(
      specRoot,
      "openspec/changes/add-code-intel-ts-and-graph/specs/ingestion/code-intelligence/spec.md",
    );
    const main = path.join(
      specRoot,
      "openspec/specs/ingestion/code-intelligence/spec.md",
    );
    const specText = await fs.readFile(fsSync.existsSync(main) ? main : active, "utf8");
    expect(specText).toContain("no_call_graph");
    expect(specText).toContain("--with-mindmap");
    expect(specText).toContain("待补充参数类型");
  });
});
