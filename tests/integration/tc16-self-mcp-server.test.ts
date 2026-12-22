import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";
import { SELF_MCP_TOOLS } from "../../src/mcp/tool-registry.js";
import { startSelfMcpHttpServer } from "../../src/mcp/transports.js";
import { createDefaultDispatcher } from "../../src/cli/main.js";
import { runCapture } from "../helpers-cli.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const BIN_PATH = path.join(REPO_ROOT, "bin/spec2agent");
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

function parseToolEnvelope(res: Record<string, unknown>): Record<string, any> {
  const items = res.content as Array<{ type: string; text: string }>;
  expect(Array.isArray(items)).toBe(true);
  expect(items.length).toBeGreaterThan(0);
  return JSON.parse(items[0]!.text);
}

describe("TC-16 Spec2Agent Self MCP Server & CLI-MCP Tool Parity", () => {
  it("runs all 8 real MCP tools end-to-end over stdio (bin/spec2agent mcp) and enforces workdir isolation", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc16-"));
    tempDirs.push(tmp);

    // 准备真实输入：Markdown 文档、TS 源码、OpenAPI 文件，并预先入库一条知识供 kb_query 实测
    const mdFile = path.join(tmp, "guide.md");
    await fs.writeFile(mdFile, "# Guide\n\n## Endpoints\n\nGET /v1/ping returns pong.\n", "utf8");

    const codeDir = path.join(tmp, "src-app");
    await fs.mkdir(codeDir, { recursive: true });
    await fs.writeFile(
      path.join(codeDir, "app.ts"),
      [
        "export interface PingReply { status: string; }",
        "export function getPing(): PingReply { return { status: 'ok' }; }",
        "declare const app: { get: (p: string, h: unknown) => void };",
        "app.get('/v1/ping', getPing);",
      ].join("\n"),
      "utf8",
    );

    // 入库一条记录供 spec2agent_kb_query 查询
    const ing = await runCapture(["ingest", "--workdir", tmp, "--source", mdFile, "--domain", "api", "--json"]);
    expect(ing.code).toBe(0);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN_PATH, "mcp", "--workdir", tmp],
      stderr: "pipe",
    });
    const client = new Client({ name: "tc16-client", version: "0.1.0" }, { capabilities: {} });

    try {
      await client.connect(transport);
      const list = await client.listTools();
      const toolNames = list.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual(
        [
          "spec2agent_doctor",
          "spec2agent_export_rag",
          "spec2agent_gen_eval",
          "spec2agent_gen_mock",
          "spec2agent_ingest",
          "spec2agent_kb_query",
          "spec2agent_kb_recall_test",
          "spec2agent_kb_sync",
          "spec2agent_lint",
          "spec2agent_package",
          "spec2agent_parse",
          "spec2agent_preview",
          "spec2agent_read_code",
        ].sort(),
      );

      // 1. spec2agent_parse
      const parseRes = await client.callTool({
        name: "spec2agent_parse",
        arguments: { input: "guide.md", emit: "openapi", output: "out-parse" },
      });
      expect(parseRes.isError).toBeFalsy();
      const parseEnv = parseToolEnvelope(parseRes);
      expect(parseEnv.ok).toBe(true);
      expect(parseEnv.data.document.sourceFormat).toBe("markdown");

      // 2. spec2agent_read_code
      const rcRes = await client.callTool({
        name: "spec2agent_read_code",
        arguments: { entry: "src-app", lang: "ts", emit: "all", outDir: "out-code" },
      });
      expect(rcRes.isError).toBeFalsy();
      const rcEnv = parseToolEnvelope(rcRes);
      expect(rcEnv.ok).toBe(true);
      expect(rcEnv.data.apiSpec.paths["/v1/ping"]?.get).toBeDefined();
      const openapiFile = path.join("out-code", "openapi.json");

      // 3. spec2agent_export_rag
      const ragRes = await client.callTool({
        name: "spec2agent_export_rag",
        arguments: { input: openapiFile, output: "out-rag", emit: "both", domain: "api" },
      });
      expect(ragRes.isError).toBeFalsy();
      const ragEnv = parseToolEnvelope(ragRes);
      expect(ragEnv.ok).toBe(true);
      expect(ragEnv.data.degraded).toBe("bm25");

      // 4. spec2agent_kb_query
      const kbRes = await client.callTool({
        name: "spec2agent_kb_query",
        arguments: { q: "pong", domain: "api", topK: 3 },
      });
      expect(kbRes.isError).toBeFalsy();
      const kbEnv = parseToolEnvelope(kbRes);
      expect(kbEnv.ok).toBe(true);
      expect(kbEnv.data.hits.length).toBeGreaterThan(0);

      // 5. spec2agent_gen_mock
      const mockRes = await client.callTool({
        name: "spec2agent_gen_mock",
        arguments: { input: openapiFile, output: "out-mock" },
      });
      expect(mockRes.isError).toBeFalsy();
      expect(parseToolEnvelope(mockRes).data.mockSetsPerEndpoint).toBe(3);

      // 6. spec2agent_gen_eval (含真实 pytest smoke 闭环)
      const evalRes = await client.callTool({
        name: "spec2agent_gen_eval",
        arguments: {
          input: openapiFile,
          output: "out-eval",
          target: "mock",
          runSmoke: true,
          gateMode: "smoke",
        },
      });
      expect(evalRes.isError).toBeFalsy();
      const evalEnv = parseToolEnvelope(evalRes);
      expect(evalEnv.ok).toBe(true);
      expect(evalEnv.data.smoke.passed).toBe(true);

      // 7. spec2agent_preview
      const prevRes = await client.callTool({
        name: "spec2agent_preview",
        arguments: { input: openapiFile, output: "out-preview", lang: "zh" },
      });
      expect(prevRes.isError).toBeFalsy();
      expect(parseToolEnvelope(prevRes).data.assertionsPassed).toBe(true);
      expect(fsSync.existsSync(path.join(tmp, "out-preview/preview.html"))).toBe(true);

      // 8. spec2agent_package
      const pkgRes = await client.callTool({
        name: "spec2agent_package",
        arguments: { input: openapiFile, output: "out-pkg" },
      });
      expect(pkgRes.isError).toBeFalsy();
      expect(fsSync.existsSync(path.join(tmp, "out-pkg/SKILL.md"))).toBe(true);

      // 9. 路径逃逸必须被拦截（PERMISSION_DENIED / 8 + isError: true）
      const escRes = await client.callTool({
        name: "spec2agent_parse",
        arguments: { input: "/etc/passwd" },
      });
      expect(escRes.isError).toBe(true);
      const escEnv = parseToolEnvelope(escRes);
      expect(escEnv.ok).toBe(false);
      expect(escEnv.error.code).toBe("PERMISSION_DENIED");
      expect(escEnv.error.exit_code).toBe(8);
    } finally {
      await transport.close().catch(() => {});
    }
  }, 30_000);

  it("enforces AUTH_REQUIRED (exit 8) without token and HTTP 401/Bearer auth on Streamable HTTP", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc16-http-"));
    tempDirs.push(tmp);
    const specFile = path.join(tmp, "api.json");
    await fs.writeFile(
      specFile,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "HTTP MCP Demo", version: "1.0.0" },
        paths: {
          "/status": {
            get: { operationId: "getStatus", responses: { "200": { description: "OK" } } },
          },
        },
      }),
      "utf8",
    );

    // 1. 非 stdio 缺失 token 启动即返回 AUTH_REQUIRED (exit 8)
    const prevToken = process.env.SPEC2AGENT_MCP_TOKEN;
    delete process.env.SPEC2AGENT_MCP_TOKEN;
    try {
      const noTok = await runCapture(["mcp", "--workdir", tmp, "--transport", "http", "--json"]);
      expect(noTok.code).toBe(8);
      expect(noTok.stdout).toBe("");
      expect(noTok.json.error.code).toBe("AUTH_REQUIRED");
    } finally {
      if (prevToken !== undefined) process.env.SPEC2AGENT_MCP_TOKEN = prevToken;
    }

    // 2. 启动 127.0.0.1 Streamable HTTP MCP Server 并验证 401 拒绝与有效 Bearer 通行
    const dispatcher = createDefaultDispatcher();
    const token = "spec2agent-test-secret-token";
    const srv = await startSelfMcpHttpServer({
      dispatcher,
      workdir: tmp,
      transport: "http",
      port: 0,
      authToken: token,
    });
    expect(srv.host).toBe("127.0.0.1");

    try {
      const unauth = await fetch(srv.url, { method: "POST", body: "{}" });
      expect(unauth.status).toBe(401);

      const wrongTok = await fetch(srv.url, {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token" },
        body: "{}",
      });
      expect(wrongTok.status).toBe(401);

      const httpTransport = new StreamableHTTPClientTransport(new URL(srv.url), {
        requestInit: {
          headers: { Authorization: `Bearer ${token}` },
        },
      });
      const client = new Client({ name: "tc16-http-client", version: "0.1.0" }, { capabilities: {} });
      await client.connect(httpTransport);
      try {
        const list = await client.listTools();
        expect(list.tools).toHaveLength(13);
        const call = await client.callTool({
          name: "spec2agent_preview",
          arguments: { input: "api.json", output: "http-prev" },
        });
        expect(call.isError).toBeFalsy();
        expect(parseToolEnvelope(call).data.endpointCount).toBe(1);
      } finally {
        await httpTransport.close().catch(() => {});
      }
    } finally {
      await srv.close();
    }
  });

  it.skipIf(!hasSpecRepo())("verifies CLI-MCP Tool Parity, zero Redis dependencies, and Spec-Code Parity", async () => {
    const dispatcher = createDefaultDispatcher();
    const byName = new Map(dispatcher.listCommands().map((c) => [c.name, c]));
    for (const tool of SELF_MCP_TOOLS) {
      const cmd = byName.get(tool.cliCommand);
      expect(cmd, `CLI command '${tool.cliCommand}' missing for MCP tool '${tool.name}'`).toBeDefined();
      expect(cmd?.implemented).toBe(true);
    }

    const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];
    expect(allDeps.some((d) => /redis/i.test(d))).toBe(false);

    const specRoot = process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
    const active = path.join(
      specRoot,
      "openspec/changes/add-self-mcp-server/specs/assets/self-mcp-server/spec.md",
    );
    const main = path.join(specRoot, "openspec/specs/assets/self-mcp-server/spec.md");
    const text = await fs.readFile(fsSync.existsSync(main) ? main : active, "utf8");
    for (const kw of ["spec2agent_parse", "spec2agent_read_code", "spec2agent_gen_eval", "127.0.0.1", "AUTH_REQUIRED", "Redis"]) {
      expect(text).toContain(kw);
    }
  });
});
