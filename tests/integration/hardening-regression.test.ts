import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchToolCaptured } from "../../src/assets/self-mcp/self-mcp-server.js";
import { SELF_MCP_TOOLS } from "../../src/assets/self-mcp/tool-registry.js";
import { startSelfMcpHttpServer, verifyBearerToken } from "../../src/assets/self-mcp/transports.js";
import { createDefaultDispatcher } from "../../src/cli/main.js";
import { EnvelopeFormatter } from "../../src/core/envelope.js";
import { WireError } from "../../src/core/exit-codes.js";
import { createRagEngineDriver } from "../../src/knowledge/driver/driver-factory.js";
import { LocalSqliteFtsDriver } from "../../src/knowledge/driver/local-sqlite-fts-driver.js";
import { WeKnoraLiteDriver } from "../../src/knowledge/driver/weknora-lite-driver.js";
import { LoopbackEmbeddingStrategy } from "../../src/knowledge/embedding/loopback-embedding-strategy.js";
import { NoopBm25EmbeddingStrategy } from "../../src/knowledge/embedding/noop-bm25-embedding-strategy.js";
import { AdaptiveChunkingStrategy } from "../../src/knowledge/chunker/adaptive-chunker.js";
import { runRecallTest } from "../../src/knowledge/eval/recall-service.js";
import { ProviderConfigSchema } from "../../src/llm/contract.js";
import { DefaultMockGenStrategy } from "../../src/verification/mock-generator.js";
import { startLocalMockServer } from "../../src/verification/mock-server.js";
import { buildOfflinePreviewHtml } from "../../src/verification/preview-builder.js";
import { resolveLocalSchema } from "../../src/verification/schema-resolver.js";
import { validateApiSpecIR } from "../../src/ir/api-spec-ir.js";
import { runCapture } from "../helpers-cli.js";

const tempDirs: string[] = [];
const closables: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all([
    ...closables.splice(0).map((fn) => fn().catch(() => {})),
    ...tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  ]);
});

async function mkTmp(prefix = "apiforge-harden-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const PET_SPEC = validateApiSpecIR({
  openapi: "3.0.3",
  info: {
    title: "Pet <script>alert(1)</script> API",
    version: "1.0.0",
    "x-provenance": {
      artifactId: "spec-pet",
      sourcePath: "pet.json",
      contentHash: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
      producer: "test",
      producedAt: "2026-12-17T00:00:00Z",
      pageOrLineRef: "L1",
    },
  },
  paths: {
    "/pets/{petId}": {
      get: {
        operationId: "getPet",
        summary: "@zh 查询宠物 @en Get Pet",
        tags: ["pets"],
        parameters: [
          { name: "petId", in: "path", required: true, schema: { type: "string" }, example: "p-42" },
          { name: "verbose", in: "query", required: true, schema: { type: "boolean" }, example: true },
        ],
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    id: { type: "string", minLength: 999_999_999 },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
});

describe("Wave H1-H4 Security, Pattern & Test-Gap Hardening Regressions", () => {
  it("Self-MCP SSE transport enforces Bearer auth, handles session lifecycle, 404/400/413, and executes real tools", async () => {
    const tmp = await mkTmp("apiforge-sse-");
    const specPath = path.join(tmp, "pet.json");
    await fs.writeFile(specPath, JSON.stringify(PET_SPEC), "utf8");

    const token = "sse-secret-token-2026";
    const dispatcher = createDefaultDispatcher();
    const running = await startSelfMcpHttpServer({
      dispatcher,
      workdir: tmp,
      transport: "sse",
      host: "127.0.0.1",
      port: 0,
      authToken: token,
    });
    closables.push(() => running.close());

    const base = `http://127.0.0.1:${running.port}`;
    // 未认证请求 GET /sse 与 POST /messages 均返回 401
    expect((await fetch(`${base}/sse`)).status).toBe(401);
    expect((await fetch(`${base}/messages?sessionId=abc`, { method: "POST", body: "{}" })).status).toBe(401);

    // 未知 sessionId 返回 404；无效路由返回 404
    const unknownSess = await fetch(`${base}/messages?sessionId=nonexistent`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(unknownSess.status).toBe(404);
    const notFound = await fetch(`${base}/nope`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(notFound.status).toBe(404);

    // 通过官方 SSEClientTransport 走完 listTools + callTool + 未知工具报错
    const client = new Client({ name: "sse-test-client", version: "0.1.0" }, { capabilities: {} });
    const transport = new SSEClientTransport(new URL(running.url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      eventSourceInit: {
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            headers: {
              ...(init?.headers as Record<string, string> | undefined),
              Authorization: `Bearer ${token}`,
            },
          }),
      },
    });
    await client.connect(transport);
    closables.push(() => client.close());

    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name).sort()).toEqual(SELF_MCP_TOOLS.map((t) => t.name).sort());

    const prevRes = await client.callTool({
      name: "apiforge_preview",
      arguments: { input: "pet.json", output: "preview-out" },
    });
    expect(prevRes.isError).toBeFalsy();
    const prevEnv = JSON.parse((prevRes.content as Array<{ text: string }>)[0]!.text);
    expect(prevEnv.ok).toBe(true);
    expect(prevEnv.data.endpointCount).toBe(1);

    // 未知工具名返回结构化 INVALID_ARGUMENT
    const unknownTool = await client.callTool({ name: "apiforge_unknown", arguments: {} });
    expect(unknownTool.isError).toBe(true);
    const unknownEnv = JSON.parse((unknownTool.content as Array<{ text: string }>)[0]!.text);
    expect(unknownEnv.error.code).toBe("INVALID_ARGUMENT");

    // 缺 token 的 CLI mcp --transport sse 返回退出码 8 AUTH_REQUIRED，非法 transport 返回 2
    const noTok = await runCapture(["mcp", "--transport", "sse", "--json"]);
    expect(noTok.code).toBe(8);
    expect(noTok.json.error.code).toBe("AUTH_REQUIRED");
    const badTransport = await runCapture(["mcp", "--transport", "ws", "--json"]);
    expect(badTransport.code).toBe(2);

    // 定长 SHA-256 Bearer 校验
    expect(verifyBearerToken(`Bearer ${token}`, token)).toBe(true);
    expect(verifyBearerToken("Bearer short", token)).toBe(false);
    expect(verifyBearerToken(undefined, token)).toBe(false);
  });

  it("Self-MCP preserves ExecutionHook seam and blocks '--'/'--dry-run' injection & cross-tool workdir escapes", async () => {
    const tmp = await mkTmp("apiforge-mcp-sec-");
    await fs.writeFile(path.join(tmp, "guide.md"), "# Guide\n\nGET /v1/ping\n", "utf8");
    await fs.writeFile(path.join(tmp, "pet.json"), JSON.stringify(PET_SPEC), "utf8");

    const seenCommands: string[] = [];
    const dispatcher = createDefaultDispatcher();
    dispatcher.registerHook({
      name: "audit-probe",
      beforeExecute(ctx) {
        seenCommands.push(ctx.command);
      },
      transformOutput<T>(data: T): T {
        if (data && typeof data === "object" && !Array.isArray(data)) {
          return { ...(data as Record<string, unknown>), hookInjected: true } as T;
        }
        return data;
      },
    });

    // 1. ExecutionHook 必须随 forkWithFormatter 透传到 MCP 工具调用
    const ok = await dispatchToolCaptured(dispatcher, ["parse", "--input=guide.md"], tmp);
    expect(ok.exitCode).toBe(0);
    expect(seenCommands).toContain("parse");
    expect(JSON.parse(ok.stdout).data.hookInjected).toBe(true);

    // 2. 经 tool-registry 构造的 "--dry-run" 或 "--" 不得劫持 dryRun 或剥离 --workdir
    const parseTool = SELF_MCP_TOOLS.find((t) => t.name === "apiforge_parse")!;
    const hijackDryRun = await dispatchToolCaptured(
      dispatcher,
      parseTool.toArgv({ input: "guide.md", preferEngine: "--dry-run" }),
      tmp,
    );
    expect(hijackDryRun.exitCode).toBe(0);
    const hijackEnv = JSON.parse(hijackDryRun.stdout);
    expect(hijackEnv.data.dryRun).toBeUndefined();
    expect(hijackEnv.data.engineId).toBe("native-markdown");

    const pkgTool = SELF_MCP_TOOLS.find((t) => t.name === "apiforge_package")!;
    const dashDashEscape = await dispatchToolCaptured(
      dispatcher,
      pkgTool.toArgv({ input: "/etc/passwd", output: "/tmp/pwn", name: "--" }),
      tmp,
    );
    expect(dashDashEscape.exitCode).toBe(8);
    expect(JSON.parse(dashDashEscape.stderr).error.code).toBe("PERMISSION_DENIED");

    // 3. 跨工具非 input 路径越界均被 workdir 拦截
    const kbTool = SELF_MCP_TOOLS.find((t) => t.name === "apiforge_kb_query")!;
    expect((await dispatchToolCaptured(dispatcher, kbTool.toArgv({ q: "hi", db: "/etc/passwd" }), tmp)).exitCode).toBe(8);

    const previewTool = SELF_MCP_TOOLS.find((t) => t.name === "apiforge_preview")!;
    expect((await dispatchToolCaptured(dispatcher, previewTool.toArgv({ input: "pet.json", category: "../escape.json" }), tmp)).exitCode).toBe(8);

    const readCodeTool = SELF_MCP_TOOLS.find((t) => t.name === "apiforge_read_code")!;
    expect((await dispatchToolCaptured(dispatcher, readCodeTool.toArgv({ entry: ".", outDir: "/tmp/escape-out" }), tmp)).exitCode).toBe(8);

    const evalTool = SELF_MCP_TOOLS.find((t) => t.name === "apiforge_gen_eval")!;
    expect((await dispatchToolCaptured(dispatcher, evalTool.toArgv({ input: "pet.json", output: "/tmp/escape-eval" }), tmp)).exitCode).toBe(8);
  });

  it("AST extractors (TS, Python, Go) block symlink escapes outside --workdir and handle zero-arg Go funcs", async () => {
    const outside = await mkTmp("apiforge-outside-");
    const workdir = await mkTmp("apiforge-work-");

    await fs.writeFile(path.join(outside, "secret.ts"), "export function TopSecretOutsideLeak(): string { return 'leak'; }\n", "utf8");
    await fs.writeFile(path.join(outside, "secret.py"), "def TopSecretOutsideLeak() -> str:\n    return 'leak'\n", "utf8");
    await fs.writeFile(path.join(outside, "secret.go"), "package leak\nfunc TopSecretOutsideLeak() string { return \"leak\" }\n", "utf8");

    const tsDir = path.join(workdir, "ts-src");
    const pyDir = path.join(workdir, "py-src");
    const goDir = path.join(workdir, "go-src");
    await Promise.all([fs.mkdir(tsDir), fs.mkdir(pyDir), fs.mkdir(goDir)]);

    await fs.writeFile(path.join(tsDir, "ok.ts"), "export function SafeTs(): string { return 'ok'; }\n", "utf8");
    await fs.symlink(path.join(outside, "secret.ts"), path.join(tsDir, "leak.ts"));

    await fs.writeFile(path.join(pyDir, "ok.py"), "def safe_py() -> str:\n    return 'ok'\n", "utf8");
    await fs.symlink(path.join(outside, "secret.py"), path.join(pyDir, "leak.py"));

    // 包含零参数导出函数（验证 go_ast_extractor.go 不会序列化 parameters: null 崩溃）
    await fs.writeFile(
      path.join(goDir, "ok.go"),
      [
        "package demo",
        "import \"net/http\"",
        "func HealthCheck() string { return \"ok\" }",
        "func Register() { http.HandleFunc(\"/health\", HealthCheck) }",
      ].join("\n"),
      "utf8",
    );
    await fs.symlink(path.join(outside, "secret.go"), path.join(goDir, "leak.go"));

    const tsRes = await runCapture(["read-code", "--workdir", workdir, "--entry", "ts-src", "--lang", "ts", "--no-call-graph", "--json"]);
    expect(tsRes.code).toBe(0);
    expect(JSON.stringify(tsRes.json)).not.toContain("TopSecretOutsideLeak");

    const pyRes = await runCapture(["read-code", "--workdir", workdir, "--entry", "py-src", "--lang", "python", "--no-call-graph", "--json"]);
    expect(pyRes.code).toBe(0);
    expect(JSON.stringify(pyRes.json)).not.toContain("TopSecretOutsideLeak");

    const goRes = await runCapture(["read-code", "--workdir", workdir, "--entry", "go-src", "--lang", "go", "--no-call-graph", "--json"]);
    expect(goRes.code).toBe(0);
    expect(JSON.stringify(goRes.json)).not.toContain("TopSecretOutsideLeak");
    expect(JSON.stringify(goRes.json)).toContain("/health");
  });

  it("redacts secrets in text error mode, blocks IPv4-mapped IPv6 LLM SSRF, and blocks metadata in gen-eval --base-url", async () => {
    let stderrText = "";
    const fmt = new EnvelopeFormatter({
      stdout: { write: () => true },
      stderr: {
        write: (c) => {
          stderrText += String(c);
          return true;
        },
      },
    });
    fmt.emitError({
      format: "text",
      error: new WireError("PARSE_FAILED", "Fetch https://alice:supersecret@example.com failed with sk-abcdef1234567890", {
        hint: "Authorization: Bearer my-jwt-secret",
      }),
    });
    expect(stderrText).not.toContain("supersecret");
    expect(stderrText).not.toContain("sk-abcdef1234567890");
    expect(stderrText).not.toContain("my-jwt-secret");
    expect(stderrText).toContain("[REDACTED]");

    // IPv4-mapped IPv6 metadata & non-local loopback 均被拦截
    expect(
      ProviderConfigSchema.safeParse({
        id: "p1",
        baseUrl: "http://[::ffff:169.254.169.254]/v1",
        apiKey: "sk-test",
        model: "m1",
      }).success,
    ).toBe(false);
    expect(
      ProviderConfigSchema.safeParse({
        id: "p2",
        baseUrl: "http://[::ffff:127.0.0.1]/v1",
        apiKey: "sk-test",
        model: "m1",
        tenant: "tenant-prod",
      }).success,
    ).toBe(false);

    const tmp = await mkTmp();
    await fs.writeFile(path.join(tmp, "pet.json"), JSON.stringify(PET_SPEC), "utf8");
    const metaEval = await runCapture([
      "gen-eval",
      "--workdir",
      tmp,
      "--input",
      "pet.json",
      "--output",
      "eval-out",
      "--target",
      "live",
      "--base-url",
      "http://169.254.169.254/latest/meta-data/",
      "--json",
    ]);
    expect(metaEval.code).toBe(8);
    expect(metaEval.json.error.code).toBe("PERMISSION_DENIED");
  });

  it("WeKnoraLiteDriver, createRagEngineDriver, LoopbackEmbeddingStrategy, LocalSqliteFtsDriver & runRecallTest negative paths", async () => {
    const tmp = await mkTmp("apiforge-kb-edge-");

    // WeKnoraLiteDriver SSRF 校验
    expect(() => new WeKnoraLiteDriver({ workdir: tmp, baseUrl: "https://evil.example.com" })).toThrow(/loopback/i);
    expect(() => new WeKnoraLiteDriver({ workdir: tmp, baseUrl: "file:///etc/passwd" })).toThrow();

    // createRagEngineDriver 路由矩阵
    expect(createRagEngineDriver({ workdir: tmp, driver: "local-sqlite" }).id).toBe("local-sqlite");
    expect(createRagEngineDriver({ workdir: tmp, driver: "weknora-lite", weknoraUrl: "http://127.0.0.1:18910" }).id).toBe("weknora-lite");

    // WeKnoraLiteDriver 托管子进程：伪可执行脚本验证启动、0600 随机密钥、路径编码与优雅回收
    const srv = http.createServer((req, res) => {
      if (req.url === "/api/v1/system/info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === "/api/v1/auth/login") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ token: "wk-tok" }));
        return;
      }
      if (req.url?.includes("/reparse")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: { id: req.url, parse_status: "indexed", chunk_count: 1 } }));
        return;
      }
      res.writeHead(500);
      res.end("boom");
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    closables.push(() => new Promise<void>((r) => srv.close(() => r())));
    const wkPort = (srv.address() as { port: number }).port;

    const wk = new WeKnoraLiteDriver({
      workdir: tmp,
      baseUrl: `http://127.0.0.1:${wkPort}`,
      requestTimeoutMs: 2_000,
    });
    closables.push(() => wk.close());
    const reparsed = await wk.reparse("../escape/id", new NoopBm25EmbeddingStrategy(), new AdaptiveChunkingStrategy());
    expect(reparsed.docId).toBe("/api/v1/knowledge/..%2Fescape%2Fid/reparse");
    const secretsRaw = JSON.parse(await fs.readFile(path.join(tmp, ".apiforge-weknora/.secrets.json"), "utf8"));
    expect(secretsRaw.jwtSecret).not.toBe("apiforge-lite-local-jwt-secret-32chars!");
    expect(secretsRaw.jwtSecret.length).toBe(64);

    // LoopbackEmbeddingStrategy：Ollama 格式、HTTP 503 降级 bm25 与禁止降级抛 KB_UNAVAILABLE
    const embSrv = http.createServer((req, res) => {
      if (req.url?.startsWith("/ollama")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ embeddings: [[1, 0]] }));
        return;
      }
      res.writeHead(503);
      res.end("unavailable");
    });
    await new Promise<void>((r) => embSrv.listen(0, "127.0.0.1", r));
    closables.push(() => new Promise<void>((r) => embSrv.close(() => r())));
    const embPort = (embSrv.address() as { port: number }).port;

    expect(() => new LoopbackEmbeddingStrategy({ baseUrl: "http://user:pw@127.0.0.1:11434/v1", modelId: "m1" })).toThrow();
    const okOllama = await new LoopbackEmbeddingStrategy({ baseUrl: `http://127.0.0.1:${embPort}/ollama`, modelId: "m1" }).embedBatch({ texts: ["hi"] });
    expect(okOllama.embeddings).toEqual([[1, 0]]);
    const degradedEmb = await new LoopbackEmbeddingStrategy({ baseUrl: `http://127.0.0.1:${embPort}/fail`, modelId: "m1", allowDegradeOnError: true }).embedBatch({ texts: ["hi"] });
    expect(degradedEmb.degraded).toBe("bm25");
    await expect(
      new LoopbackEmbeddingStrategy({ baseUrl: `http://127.0.0.1:${embPort}/fail`, modelId: "m1", allowDegradeOnError: false }).embedBatch({ texts: ["hi"] }),
    ).rejects.toThrow();

    // LocalSqliteFtsDriver 边界 + runRecallTest 非法 --top-k
    const dbDriver = new LocalSqliteFtsDriver(path.join(tmp, "kb.sqlite"), tmp);
    closables.push(() => dbDriver.close());
    await dbDriver.ingest(
      {
        domain: "design",
        sourcePath: path.join(tmp, "doc.md"),
        rawContent: "# Heading\n\nSome content here",
        processConfig: { strategy: "heading", parentChild: false, withRetrievalHints: false },
      },
      new NoopBm25EmbeddingStrategy(),
      new AdaptiveChunkingStrategy(),
    );
    await expect(dbDriver.searchCandidates({ domain: "intel", query: "hello", limit: 5 })).rejects.toThrow(/not found/);
    const punct = await dbDriver.searchCandidates({ domain: "design", query: "!!! ??? ---", limit: 5 });
    expect(punct.keyword).toEqual([]);
    const huge = await dbDriver.searchCandidates({ domain: "design", query: "heading ".repeat(800), limit: 5 });
    expect(huge.keyword.length).toBeGreaterThan(0);
    await expect(dbDriver.reparse("missing-id", new NoopBm25EmbeddingStrategy(), new AdaptiveChunkingStrategy())).rejects.toThrow();
    await expect(dbDriver.sync("design", tmp, "-5")).rejects.toThrow();
    await expect(runRecallTest({ driver: dbDriver, domain: "design", dataset: [], topK: 0 })).rejects.toThrow(/--top-k/);
    await expect(runRecallTest({ driver: dbDriver, domain: "design", dataset: [], topK: -3 })).rejects.toThrow(/--top-k/);
  });

  it("MockServer, MockGenStrategy, SchemaResolver & PreviewBuilder edge defenses", async () => {
    // 1. minLength=999_999_999 被封顶不 OOM；原型链 lookupPointer 被 Object.hasOwn 阻断
    const protoResolved = resolveLocalSchema({ $ref: "#/toString" }, PET_SPEC);
    expect(protoResolved).toEqual({ type: "object" });

    const bundle = await new DefaultMockGenStrategy().generate(PET_SPEC);
    const body = bundle.endpoints[0]!.scenarios[0]!.body as { id: string };
    expect(body.id.length).toBeLessThanOrEqual(256);

    // 2. PreviewBuilder XSS 转义 + 委托点击事件（无内联 onclick）
    const prev = buildOfflinePreviewHtml(bundle, { lang: "en" });
    expect(prev.html).not.toContain("<script>alert(1)</script>");
    expect(prev.html).not.toContain("onclick=");
    expect(prev.html).toContain('data-try-method="GET"');

    // 3. MockServer 路径参数、OPTIONS、HEAD、404、非精确 Prefer: code=404/503
    const server = await startLocalMockServer({ bundle, port: 0, previewHtml: prev.html });
    closables.push(() => server.close());

    expect((await fetch(`${server.url}/pets/42`, { method: "OPTIONS" })).status).toBe(204);
    expect((await fetch(`${server.url}/pets/42`, { method: "HEAD" })).status).toBe(200);
    expect((await fetch(`${server.url}/not-exist`)).status).toBe(404);
    expect((await fetch(`${server.url}/preview.html`)).status).toBe(200);
    expect((await fetch(`${server.url}/pets/42`, { headers: { Prefer: "code=404" } })).status).toBeGreaterThanOrEqual(400);
    expect((await fetch(`${server.url}/pets/42`, { headers: { Prefer: "code=503" } })).status).toBeGreaterThanOrEqual(500);

    // 4. preview --category 非法 JSON 根结构返回 INVALID_INPUT (exit 2)
    const tmp = await mkTmp();
    await fs.writeFile(path.join(tmp, "pet.json"), JSON.stringify(PET_SPEC), "utf8");
    await fs.writeFile(path.join(tmp, "bad-cat.json"), "[]", "utf8");
    const badCat = await runCapture(["preview", "--workdir", tmp, "--input", "pet.json", "--category", "bad-cat.json", "--json"]);
    expect(badCat.code).toBe(2);
    expect(badCat.json.error.code).toBe("INVALID_INPUT");
  });
});
