import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getEmbeddedCliSkills,
  verifySkillMcpParity,
} from "../../src/assets/packager/client-manifests.js";
import { SELF_MCP_TOOLS } from "../../src/mcp/tool-registry.js";
import {
  ConnectorMetadataRegistry,
  ConnectorSyncRunner,
  LocalDirConnector,
  RssFeedConnector,
  WebUrlConnector,
  type Connector,
} from "../../src/ingestion/doc-parser/plugins/connectors.js";
import {
  InputPluginRegistry,
  PLUGINS_ENABLED_DEFAULT,
} from "../../src/ingestion/doc-parser/plugins/plugin-loader.js";
import {
  CANONICAL_OUTPUT_ENGINES,
  OUTPUT_ENGINE_COUNT,
  OutputDriverRegistry,
  OutputEngineFactory,
  type VectorOutputDriver,
} from "../../src/knowledge/exporter/output-plugins/engine-factory.js";
import {
  DifyOutputPlugin,
  RagflowOutputPlugin,
  StaticSitePublishPlugin,
} from "../../src/knowledge/exporter/output-plugins/target-plugins.js";
import { runCapture } from "../helpers-cli.js";

describe("TC-23 Optional Wave O3 / O06 — Input Plugins, Output Targets & Client Ecosystem", () => {
  let tmpDir: string;
  const closables: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc23-"));
  });

  afterEach(async () => {
    while (closables.length > 0) {
      await closables.pop()!();
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("1. C2 enforces plugins.enabled_default=false and loads custom parser plugin with --use-plugins", async () => {
    expect(PLUGINS_ENABLED_DEFAULT).toBe(false);

    const pluginRoot = path.join(tmpDir, "plugins/custom-kv");
    await fs.mkdir(pluginRoot, { recursive: true });
    await fs.writeFile(
      path.join(pluginRoot, "spec2agent-plugin.json"),
      JSON.stringify(
        {
          id: "custom-kv",
          version: "1.0.0",
          kind: "parser",
          extensions: [".kvdoc"],
          format: "text",
          entry: "./parser.mjs",
        },
        null,
        2,
      ),
      "utf8",
    );
    await fs.writeFile(
      path.join(pluginRoot, "parser.mjs"),
      [
        'import fs from "node:fs/promises";',
        'import { createHash } from "node:crypto";',
        "export function createParserStrategy() {",
        "  return {",
        '    id: "custom-kv",',
        '    supportedFormats: ["text"],',
        "    canHandle: (p, fmt) => fmt === 'text' && p.endsWith('.kvdoc'),",
        "    async parse(req) {",
        '      const raw = await fs.readFile(req.inputPath, "utf8");',
        '      const hash = "sha256:" + createHash("sha256").update(raw).digest("hex");',
        '      const docId = "doc-" + hash.slice(7, 19);',
        '      const md = "# Custom KV Doc\\n\\n" + raw;',
        "      return {",
        "        markdown: md,",
        "        document: {",
        "          docId,",
        '          sourceFormat: "text",',
        '          classification: "structured",',
        '          sections: [{ id: "kv-1", title: "Custom KV", level: 1, content: raw.trim() }],',
        "          provenance: {",
        "            artifactId: docId,",
        "            sourcePath: req.inputPath,",
        "            contentHash: hash,",
        '            producer: "plugin/custom-kv",',
        "            producedAt: new Date().toISOString(),",
        '            pageOrLineRef: "L1",',
        "          },",
        "        },",
        '        spans: [{ stage: "extract", durationMs: 1, detail: { plugin: "custom-kv" } }],',
        "      };",
        "    },",
        "  };",
        "}",
      ].join("\n"),
      "utf8",
    );

    const sampleFile = path.join(tmpDir, "spec.kvdoc");
    await fs.writeFile(sampleFile, "endpoint = GET /v1/widgets\nowner = platform\n", "utf8");

    // 默认禁用：未传 --use-plugins 必须返回退出码 8 (PERMISSION_DENIED)
    const denied = await runCapture([
      "--workdir",
      tmpDir,
      "parse",
      "--input",
      sampleFile,
      "--plugin-dir",
      path.join(tmpDir, "plugins"),
      "--plugin",
      "custom-kv",
      "--json",
    ]);
    expect(denied.code).toBe(8);
    expect(denied.stdout).toBe("");
    expect(JSON.parse(denied.stderr).error.code).toBe("PERMISSION_DENIED");

    // 显式启用 --use-plugins 成功加载并产出合法 DocumentIR
    const ok = await runCapture([
      "--workdir",
      tmpDir,
      "parse",
      "--input",
      sampleFile,
      "--use-plugins",
      "--plugin-dir",
      path.join(tmpDir, "plugins"),
      "--plugin",
      "custom-kv",
      "--json",
    ]);
    expect(ok.code).toBe(0);
    expect(ok.json.data.engineId).toBe("custom-kv");
    expect(ok.json.data.document.provenance.producer).toBe("plugin/custom-kv");

    // 越界 entry 路径被 --workdir 守卫阻断
    const evilDir = path.join(tmpDir, "evil-plugins/escape");
    await fs.mkdir(evilDir, { recursive: true });
    await fs.writeFile(
      path.join(evilDir, "spec2agent-plugin.json"),
      JSON.stringify({
        id: "escape",
        version: "1.0.0",
        kind: "parser",
        entry: "../../../../etc/passwd",
      }),
      "utf8",
    );
    await expect(
      new InputPluginRegistry().loadFromDirectory({
        pluginDir: path.join(tmpDir, "evil-plugins"),
        workdir: tmpDir,
        usePlugins: true,
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("2. C2 ConnectorMetadataRegistry & ConnectorSyncRunner handle overlap guard, incremental cursor, deletions, partial errors, and URL/RSS snapshots", async () => {
    const metaReg = new ConnectorMetadataRegistry();
    for (const id of ["feishu", "lark", "gitlab", "notion", "yuque", "rss", "git", "web-url", "local-dir"]) {
      expect(metaReg.get(id)).toBeDefined();
    }
    expect(metaReg.get("feishu")?.authKind).toBe("oauth2");

    // 增量游标 + 删除检测 + 部分同步错误契约 + 并发重叠守卫
    let phase = 1;
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const fakeConnector: Connector = {
      id: "mock-source",
      metadata: metaReg.get("yuque")!,
      async listItems() {
        if (phase === 0) {
          await gate;
        }
        if (phase <= 1) {
          return [
            { id: "doc-1", title: "Doc 1", updatedAt: "2026-12-18T00:00:00Z" },
            { id: "doc-2", title: "Doc 2", updatedAt: "2026-12-18T00:00:00Z" },
            { id: "doc-bad", title: "Bad", updatedAt: "2026-12-18T00:00:00Z" },
          ];
        }
        return [
          { id: "doc-1", title: "Doc 1", updatedAt: "2026-12-18T00:00:00Z" }, // unchanged -> skip
          { id: "doc-3", title: "Doc 3", updatedAt: "2026-12-18T01:00:00Z" }, // new -> sync (doc-2 deleted)
        ];
      },
      async fetchItem(id: string) {
        if (id === "doc-bad") throw new Error("upstream 502");
        return {
          id,
          title: id,
          updatedAt: phase <= 1 ? "2026-12-18T00:00:00Z" : "2026-12-18T01:00:00Z",
          content: `content of ${id}`,
          mimeType: "text/markdown",
        };
      },
    };

    const runner = new ConnectorSyncRunner();
    // 验证并发重叠守卫
    phase = 0;
    const p1 = runner.runIncrementalSync({ connector: fakeConnector, sourceKey: "space-a" });
    await expect(
      runner.runIncrementalSync({ connector: fakeConnector, sourceKey: "space-a" }),
    ).rejects.toThrow(/Concurrent sync/);
    releaseFirst();
    const r1 = await p1;
    expect(r1.syncedItems.map((i) => i.id)).toEqual(["doc-1", "doc-2"]);
    expect(r1.partialErrors).toHaveLength(1);
    expect(r1.partialErrors[0]?.itemId).toBe("doc-bad");
    // 存在部分失败时不推进 lastSyncTime 水位，且未成功同步的新条目不误入 knownIds
    expect(r1.nextCursor.lastSyncTime).toBeUndefined();

    phase = 2;
    const r2 = await runner.runIncrementalSync({
      connector: fakeConnector,
      sourceKey: "space-a",
      cursor: r1.nextCursor,
    });
    expect(r2.skippedIds).toEqual(["doc-1"]);
    expect(r2.syncedItems.map((i) => i.id)).toEqual(["doc-3"]);
    expect(r2.deletedIds).toEqual(["doc-2"]);
    expect(r2.nextCursor.lastSyncTime).toBeTruthy();

    // LocalDirConnector StreamingConnector 验证
    const docsDir = path.join(tmpDir, "local-docs");
    await fs.mkdir(docsDir, { recursive: true });
    await fs.writeFile(path.join(docsDir, "a.md"), "# A", "utf8");
    const localConn = new LocalDirConnector(docsDir, tmpDir);
    const streamed: string[] = [];
    for await (const item of localConn.streamItems()) {
      streamed.push(item.id);
    }
    expect(streamed).toEqual(["a.md"]);

    // WebUrlConnector & RssFeedConnector 网页快照持久化验证
    const srv = http.createServer((req, res) => {
      if (req.url === "/feed.xml") {
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(
          `<?xml version="1.0"?><rss><channel><item><title>API v2 Release</title><link>http://127.0.0.1/doc</link><description>New endpoints</description></item></channel></rss>`,
        );
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body><h1>Online API Docs</h1></body></html>");
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    closables.push(() => new Promise<void>((r) => srv.close(() => r())));
    const port = (srv.address() as { port: number }).port;

    const prevLoopback = process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH;
    process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH = "1";
    try {
      const webConn = new WebUrlConnector([`http://127.0.0.1:${port}/doc.html`], tmpDir);
      const webReport = await runner.runIncrementalSync({ connector: webConn, sourceKey: "web" });
      expect(webReport.syncedItems[0]?.snapshotPath).toBeTruthy();
      await expect(fs.stat(webReport.syncedItems[0]!.snapshotPath!)).resolves.toBeDefined();

      const rssConn = new RssFeedConnector(`http://127.0.0.1:${port}/feed.xml`, tmpDir);
      const rssReport = await runner.runIncrementalSync({ connector: rssConn, sourceKey: "rss" });
      expect(rssReport.syncedItems).toHaveLength(1);
      expect(rssReport.syncedItems[0]?.title).toBe("API v2 Release");
      expect(rssReport.syncedItems[0]?.snapshotPath).toBeTruthy();
    } finally {
      if (prevLoopback === undefined) delete process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH;
      else process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH = prevLoopback;
    }
  });

  it("3. C3 9-engine OutputEngineFactory, generation guard/cooldown, and Dify/RAGFlow/static-site plugins", async () => {
    const factory = new OutputEngineFactory();
    expect(OUTPUT_ENGINE_COUNT).toBe(9);
    expect(factory.listEngines()).toEqual(CANONICAL_OUTPUT_ENGINES);

    // generation guard + failure cooldown 验证
    let clock = 1000;
    let shouldFail = false;
    const flakyDriver: VectorOutputDriver = {
      engine: "qdrant",
      storeId: "prod-1",
      async write(req) {
        if (shouldFail) throw new Error("qdrant unreachable");
        return {
          engine: "qdrant",
          storeId: req.storeId,
          generation: req.generation ?? 1,
          recordCount: req.chunks.length,
          writtenPath: path.join(req.outputDir, "mock.json"),
        };
      },
    };
    const registry = new OutputDriverRegistry(factory, {
      failureThreshold: 2,
      cooldownMs: 5_000,
      nowMs: () => clock,
    });
    registry.registerDriver(flakyDriver, 2);

    const writeReq = {
      storeId: "prod-1",
      workdir: tmpDir,
      outputDir: tmpDir,
      chunks: [],
      embeddingResult: { modelId: null, dimensions: 0, embeddings: null, degraded: "bm25" as const },
    };
    // 过期 generation=1 被阻断
    await expect(registry.executeWrite("qdrant", { ...writeReq, generation: 1 })).rejects.toThrow(
      /stale write generation/i,
    );
    // 连续失败 2 次进入冷却期
    shouldFail = true;
    await expect(registry.executeWrite("qdrant", { ...writeReq, generation: 2 })).rejects.toThrow(
      /qdrant unreachable/,
    );
    await expect(registry.executeWrite("qdrant", { ...writeReq, generation: 2 })).rejects.toThrow(
      /qdrant unreachable/,
    );
    await expect(registry.executeWrite("qdrant", { ...writeReq, generation: 2 })).rejects.toMatchObject({
      code: "KB_UNAVAILABLE",
    });
    // 冷却窗口过后恢复成功
    clock += 6_000;
    shouldFail = false;
    const recovered = await registry.executeWrite("qdrant", { ...writeReq, generation: 3 });
    expect(recovered.generation).toBe(3);

    // Dify / RAGFlow mock 服务端推送 + CLI --use-plugins 集成
    const received: Array<{ url: string; auth?: string; body: Record<string, unknown> }> = [];
    const srv = http.createServer((req, res) => {
      let buf = "";
      req.on("data", (c) => {
        buf += String(c);
      });
      req.on("end", () => {
        received.push({
          url: req.url ?? "",
          ...(req.headers.authorization ? { auth: req.headers.authorization } : {}),
          body: JSON.parse(buf || "{}"),
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    closables.push(() => new Promise<void>((r) => srv.close(() => r())));
    const port = (srv.address() as { port: number }).port;

    const mdFile = path.join(tmpDir, "api-doc.md");
    await fs.writeFile(mdFile, "# Billing\n\n## Orders\nPOST /v1/orders creates an order.\n", "utf8");

    // 未传 --use-plugins 拒绝 --target-engine
    const denied = await runCapture([
      "--workdir",
      tmpDir,
      "export-rag",
      "--input",
      mdFile,
      "--output",
      path.join(tmpDir, "rag-denied"),
      "--target-engine",
      "qdrant",
      "--json",
    ]);
    expect(denied.code).toBe(8);

    // 经 CLI 推送到 Dify + 导出 qdrant 引擎包（环回推送须显式开启 SPEC2AGENT_ALLOW_LOOPBACK_PUSH=1）
    const prevLoopbackPush = process.env.SPEC2AGENT_ALLOW_LOOPBACK_PUSH;
    process.env.SPEC2AGENT_ALLOW_LOOPBACK_PUSH = "1";
    let difyCli!: Awaited<ReturnType<typeof runCapture>>;
    try {
      difyCli = await runCapture([
        "--workdir",
        tmpDir,
        "export-rag",
        "--input",
        mdFile,
        "--output",
        path.join(tmpDir, "rag-dify"),
        "--use-plugins",
        "--target-engine",
        "qdrant",
        "--target-plugin",
        "dify",
        "--target-url",
        `http://127.0.0.1:${port}`,
        "--dataset-id",
        "ds-001",
        "--target-token",
        "tok-dify-secret",
        "--json",
      ]);
      expect(difyCli.code).toBe(0);
      expect(difyCli.json.data.targetEngineResult.engine).toBe("qdrant");
      expect(difyCli.json.data.targetPluginResult.pluginId).toBe("dify");
      expect(received[0]?.url).toBe("/v1/datasets/ds-001/document/create-by-text");
      expect(received[0]?.auth).toBe("Bearer tok-dify-secret");

      // 直接调用 DifyOutputPlugin / RagflowOutputPlugin / StaticSitePublishPlugin
      const ragflowRes = await new RagflowOutputPlugin().push({
        baseUrl: `http://127.0.0.1:${port}`,
        datasetId: "rf-99",
        apiToken: "tok-rf",
        documentName: "api-doc.md",
        chunks: difyCli.json.data.chunks,
        usePlugins: true,
      });
      expect(ragflowRes.pluginId).toBe("ragflow");
      expect(received[1]?.url).toBe("/api/v1/datasets/rf-99/documents");

      const difyDirect = await new DifyOutputPlugin().push({
        baseUrl: `http://127.0.0.1:${port}`,
        datasetId: "ds-002",
        documentName: "api-doc.md",
        chunks: difyCli.json.data.chunks,
        usePlugins: true,
      });
      expect(difyDirect.statusCode).toBe(200);
    } finally {
      if (prevLoopbackPush === undefined) delete process.env.SPEC2AGENT_ALLOW_LOOPBACK_PUSH;
      else process.env.SPEC2AGENT_ALLOW_LOOPBACK_PUSH = prevLoopbackPush;
    }

    const siteOut = await new StaticSitePublishPlugin().publish({
      title: "Billing Docs Site",
      outputDir: path.join(tmpDir, "static-site"),
      workdir: tmpDir,
      chunks: difyCli.json.data.chunks,
      usePlugins: true,
    });
    const siteHtml = await fs.readFile(siteOut.indexPath, "utf8");
    expect(siteHtml).not.toMatch(/https?:\/\/.*(cdn|unpkg|jsdelivr)/i);
    const siteManifest = JSON.parse(await fs.readFile(siteOut.manifestPath, "utf8")) as {
      offlineSelfContained: boolean;
    };
    expect(siteManifest.offlineSelfContained).toBe(true);
  });

  it("4. C4 generates multi-client import manifests (Dify/Cline/Continue/VS Code) and enforces Skill/MCP tool parity", async () => {
    // 1. CLI 内嵌 Skills 与 Self-MCP 8 工具 1:1 Parity 检查
    const embedded = getEmbeddedCliSkills();
    expect(embedded.map((s) => s.mcpToolName).sort()).toEqual(
      SELF_MCP_TOOLS.map((t) => t.name).sort(),
    );

    // 2. spec2agent package --clients all 端到端产出多端清单与 Parity 报告
    const specPath = path.join(tmpDir, "petstore.json");
    await fs.writeFile(
      specPath,
      JSON.stringify(
        {
          openapi: "3.0.3",
          info: { title: "Petstore API", version: "1.0.0" },
          paths: {
            "/pets": {
              get: { operationId: "listPets", summary: "List pets", responses: { "200": { description: "ok" } } },
              post: { operationId: "createPet", summary: "Create pet", responses: { "201": { description: "created" } } },
            },
          },
          provenance: {
            artifactId: "petstore-spec",
            sourcePath: specPath,
            contentHash: `sha256:${"c".repeat(64)}`,
            producer: "tc23",
            producedAt: "2026-12-18T00:00:00Z",
            pageOrLineRef: "L1",
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const outDir = path.join(tmpDir, "pkg-clients");
    const res = await runCapture([
      "--workdir",
      tmpDir,
      "package",
      "--input",
      specPath,
      "--clients",
      "all",
      "--output",
      outDir,
      "--json",
    ]);
    expect(res.code).toBe(0);
    expect(res.json.data.parity.ok).toBe(true);
    expect(res.json.data.parity.expectedToolCount).toBe(2);

    for (const fname of [
      "SKILL.md",
      "mcp-server.json",
      "skills-batch.json",
      "dify-tool-provider.json",
      "vscode-mcp.json",
      "cursor-mcp.json",
      "codex-mcp.json",
      "claude-mcp.json",
      "github-mcp.json",
    ]) {
      const text = await fs.readFile(path.join(outDir, fname), "utf8");
      expect(text.length).toBeGreaterThan(20);
    }

    const vscode = JSON.parse(await fs.readFile(path.join(outDir, "vscode-mcp.json"), "utf8")) as {
      servers: Record<string, { type: string }>;
      toolNames: string[];
    };
    const expectedNames = (res.json.data.tools as Array<{ name: string }>).map((t) => t.name);
    expect(vscode.servers["petstore-api"]?.type).toBe("stdio");
    expect(vscode.toolNames).toEqual(expectedNames);

    // 3. Parity 校验应能检出漏掉的工具
    const brokenParity = verifySkillMcpParity({
      expectedTools: res.json.data.tools,
      skillMarkdown: "# Empty Skill\n",
    });
    expect(brokenParity.ok).toBe(false);
    expect(brokenParity.missingInSkill).toEqual(expectedNames);
  });
});
