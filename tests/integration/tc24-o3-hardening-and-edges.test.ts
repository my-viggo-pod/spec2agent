import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildClientImportManifests,
  getEmbeddedCliSkills,
  verifySkillMcpParity,
} from "../../src/assets/packager/client-manifests.js";
import { EnterpriseSkillTemplateStrategy } from "../../src/assets/packager/enterprise-skill-template.js";
import { buildMcpServerConfigArtifact } from "../../src/assets/packager/mcp-bundle-builder.js";
import { validateRemoteHostForSsrf } from "../../src/core/network-guard.js";
import { StructuredConfigLogParserStrategy } from "../../src/ingestion/doc-parser/parsers/structured-log-parser.js";
import {
  ConnectorSyncRunner,
  LocalDirConnector,
  RssFeedConnector,
  WebUrlConnector,
  type Connector,
} from "../../src/ingestion/doc-parser/plugins/connectors.js";
import { InputPluginRegistry } from "../../src/ingestion/doc-parser/plugins/plugin-loader.js";
import { saveSnapshot } from "../../src/ingestion/doc-parser/snapshot.js";
import type { ApiSpecIR } from "../../src/ir/api-spec-ir.js";
import { SELF_MCP_TOOL_BY_NAME, SELF_MCP_TOOLS } from "../../src/mcp/tool-registry.js";
import { ModuleAggregatedChunkingStrategy } from "../../src/knowledge/chunker/module-aggregated-chunker.js";
import { LocalOnnxEmbeddingStrategy } from "../../src/knowledge/embedding/local-onnx-embedding-strategy.js";
import {
  OutputDriverRegistry,
  OutputEngineFactory,
  type VectorOutputDriver,
} from "../../src/knowledge/exporter/output-plugins/engine-factory.js";
import {
  DifyOutputPlugin,
  RagflowOutputPlugin,
  StaticSitePublishPlugin,
} from "../../src/knowledge/exporter/output-plugins/target-plugins.js";
import {
  InMemoryBm25Index,
  InMemoryBm25RetrievalStrategy,
} from "../../src/knowledge/retrieval/in-memory-bm25.js";
import { PlannedRetrievalStrategy } from "../../src/knowledge/retrieval/planned-retrieval-strategy.js";
import { RuleBasedQueryPlanner } from "../../src/knowledge/retrieval/query-planner.js";
import { SemanticBusinessMockGenStrategy } from "../../src/verification/semantic-mock-generator.js";
import { runCapture } from "../helpers-cli.js";

function makeMinimalSpec(sourcePath: string): ApiSpecIR {
  return {
    openapi: "3.0.3",
    info: { title: "Hardening API", version: "1.0.0" },
    paths: {
      "/v1/orders": {
        post: {
          operationId: "createOrder",
          tags: ["orders"],
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    customerEmail: { type: "string" },
                    traceId: { type: "string", format: "uuid" },
                    format: { type: "string" },
                    valid: { type: "string" },
                    code: { type: "string", maxLength: 6 },
                    nested: {
                      type: "object",
                      properties: {
                        items: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: {
                              contactEmail: { type: "string" },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "ok",
              content: {
                "application/json": {
                  schema: {
                    oneOf: [
                      {
                        type: "object",
                        properties: {
                          orderId: { type: "string", format: "uuid" },
                          customerEmail: { type: "string" },
                          createdAt: { type: "string" },
                          format: { type: "string" },
                          tier: { type: "string", enum: ["free", "pro"] },
                          fixedConst: { type: "string", const: "LOCKED" },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        },
        get: {
          operationId: "getExplicitMedia",
          tags: ["orders"],
          responses: {
            "200": {
              description: "explicit media example",
              content: {
                "application/json": {
                  example: { customerEmail: "keep-media-example@exact.test", status: "custom" },
                  schema: {
                    type: "object",
                    properties: {
                      customerEmail: { type: "string" },
                      status: { type: "string" },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    provenance: {
      artifactId: "hardening-spec",
      sourcePath,
      contentHash: `sha256:${"d".repeat(64)}`,
      producer: "tc24",
      producedAt: "2026-12-18T00:00:00Z",
      pageOrLineRef: "L1",
    },
  };
}

describe("TC-24 Optional Wave O3 Hardening, Security & Edge-Case Regressions", () => {
  let tmpDir: string;
  const closables: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc24-"));
  });

  afterEach(async () => {
    while (closables.length > 0) {
      await closables.pop()!();
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("1. Blocks --store-id traversal (F-01), preserves local-onnx vectors in --target-engine (F-02), and redacts --target-token (F-04)", async () => {
    const mdFile = path.join(tmpDir, "api.md");
    await fs.writeFile(mdFile, "# Payments\n\n## Create Invoice\nPOST /v1/invoices creates a billing invoice.\n", "utf8");

    // F-01: --store-id 路径穿越返回退出码 8 (PERMISSION_DENIED)
    const escapeRes = await runCapture([
      "--workdir",
      tmpDir,
      "export-rag",
      "--input",
      mdFile,
      "--output",
      path.join(tmpDir, "out-escape"),
      "--use-plugins",
      "--target-engine",
      "qdrant",
      "--store-id",
      "../../outside",
      "--json",
    ]);
    expect(escapeRes.code).toBe(8);
    expect(JSON.parse(escapeRes.stderr).error.code).toBe("PERMISSION_DENIED");

    // F-01 + F-02: 合法 --store-id + --embedding-engine local-onnx 透传真实非空向量
    const vecOutDir = path.join(tmpDir, "out-vec");
    const vecRes = await runCapture([
      "--workdir",
      tmpDir,
      "export-rag",
      "--input",
      mdFile,
      "--output",
      vecOutDir,
      "--chunker",
      "module",
      "--embedding-engine",
      "local-onnx",
      "--use-plugins",
      "--target-engine",
      "qdrant",
      "--store-id",
      "prod-eu",
      "--json",
    ]);
    expect(vecRes.code).toBe(0);
    const engineFile = path.join(vecOutDir, "qdrant-prod-eu.output.json");
    const parsedEngine = JSON.parse(await fs.readFile(engineFile, "utf8")) as {
      storeId: string;
      degraded: string | null;
      records: Array<{ vector: number[] | null }>;
    };
    expect(parsedEngine.storeId).toBe("prod-eu");
    expect(parsedEngine.degraded).toBeNull();
    expect(parsedEngine.records.length).toBeGreaterThan(0);
    expect(Array.isArray(parsedEngine.records[0]?.vector)).toBe(true);
    expect(parsedEngine.records[0]!.vector!.length).toBe(128);

    // F-04: --target-token 在 --dry-run 与错误 retry_argv 中均被脱敏
    const secretTok = "dify_secret_token_xyz987";
    const dryRes = await runCapture([
      "--workdir",
      tmpDir,
      "--dry-run",
      "export-rag",
      "--input",
      mdFile,
      "--use-plugins",
      "--target-plugin",
      "dify",
      "--target-url",
      "https://api.dify.example",
      "--dataset-id",
      "ds-1",
      "--target-token",
      secretTok,
      "--json",
    ]);
    expect(dryRes.code).toBe(0);
    expect(dryRes.stdout).not.toContain(secretTok);
    expect(dryRes.stdout).toContain("[REDACTED]");

    // F-17: 缺少 --dataset-id 时在写盘前报错，且 retry_argv 不泄露 --target-token
    const noDiskDir = path.join(tmpDir, "must-not-exist");
    const missingDs = await runCapture([
      "--workdir",
      tmpDir,
      "export-rag",
      "--input",
      mdFile,
      "--output",
      noDiskDir,
      "--use-plugins",
      "--target-plugin",
      "dify",
      "--target-url",
      "https://api.dify.example",
      "--target-token",
      secretTok,
      "--json",
    ]);
    expect(missingDs.code).toBe(2);
    expect(missingDs.stderr).not.toContain(secretTok);
    expect(missingDs.stderr).toContain("[REDACTED]");
    await expect(fs.stat(noDiskDir)).rejects.toThrow();

    // F-17: 未传 --use-plugins 拒绝 --target-plugin；--embedding-engine loopback 缺 URL 拒绝
    const deniedPlugin = await runCapture([
      "--workdir",
      tmpDir,
      "export-rag",
      "--input",
      mdFile,
      "--target-plugin",
      "static-site",
      "--json",
    ]);
    expect(deniedPlugin.code).toBe(8);

    const badLoopback = await runCapture([
      "--workdir",
      tmpDir,
      "export-rag",
      "--input",
      mdFile,
      "--embedding-engine",
      "loopback",
      "--json",
    ]);
    expect(badLoopback.code).toBe(2);
  });

  it("2. Enforces SSRF guards (F-03, F-06), HTTP error retryability, StaticSite XSS/CSP (F-08), and CLI ragflow/static-site", async () => {
    // F-06: IPv6 NAT64 / 6to4 / IPv4-compatible / site-local / multicast / trailing-dot / DNS fail-closed
    for (const blockedHost of [
      "localhost.",
      "metadata.google.internal.",
      "64:ff9b::169.254.169.254",
      "2002:7f00:0001::1",
      "::169.254.169.254",
      "fec0::1",
      "ff02::1",
      "nonexistent.invalid.spec2agent.local",
    ]) {
      const verdict = await validateRemoteHostForSsrf(blockedHost);
      expect(verdict.allowed, `expected ${blockedHost} to be blocked`).toBe(false);
    }

    const srv = http.createServer((req, res) => {
      if (req.url?.includes("ds-401")) {
        res.writeHead(401, { "content-type": "text/plain" });
        res.end("unauthorized token tok-secret-echo-401");
        return;
      }
      if (req.url?.includes("ds-429")) {
        res.writeHead(429, { "content-type": "text/plain" });
        res.end("rate limited");
        return;
      }
      if (req.url?.includes("ds-502")) {
        res.writeHead(502, { "content-type": "text/plain" });
        res.end("bad gateway");
        return;
      }
      if (req.url?.includes("ds-302")) {
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    closables.push(() => new Promise<void>((r) => srv.close(() => r())));
    const port = (srv.address() as { port: number }).port;

    const prevPush = process.env.SPEC2AGENT_ALLOW_LOOPBACK_PUSH;
    delete process.env.SPEC2AGENT_ALLOW_LOOPBACK_PUSH;
    try {
      // SEC-02: 未显式传入 usePlugins=true 时默认 fail-closed 拒绝（plugins.enabled_default=false）
      await expect(
        new DifyOutputPlugin().push({
          baseUrl: `http://127.0.0.1:${port}`,
          datasetId: "ds-1",
          documentName: "doc.md",
          chunks: [],
          allowLoopback: true,
        }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      await expect(
        new RagflowOutputPlugin().push({
          baseUrl: `http://127.0.0.1:${port}`,
          datasetId: "ds-1",
          documentName: "doc.md",
          chunks: [],
          allowLoopback: true,
        }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

      // F-03: 默认禁止 loopback 直推（未经 SPEC2AGENT_ALLOW_LOOPBACK_PUSH=1）
      await expect(
        new DifyOutputPlugin().push({
          baseUrl: `http://127.0.0.1:${port}`,
          datasetId: "ds-1",
          documentName: "doc.md",
          chunks: [],
          usePlugins: true,
        }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

      // 阻断云元数据、内网 IP、非 http、内嵌凭证与 dot-segment datasetId
      await expect(
        new RagflowOutputPlugin().push({
          baseUrl: "http://169.254.169.254",
          datasetId: "ds-1",
          documentName: "doc.md",
          chunks: [],
          usePlugins: true,
        }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      await expect(
        new DifyOutputPlugin().push({
          baseUrl: "file:///etc/passwd",
          datasetId: "ds-1",
          documentName: "doc.md",
          chunks: [],
          usePlugins: true,
        }),
      ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
      await expect(
        new DifyOutputPlugin().push({
          baseUrl: "https://user:pass@api.dify.example",
          datasetId: "ds-1",
          documentName: "doc.md",
          chunks: [],
          usePlugins: true,
        }),
      ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
      await expect(
        new DifyOutputPlugin().push({
          baseUrl: `http://127.0.0.1:${port}`,
          datasetId: "..",
          documentName: "doc.md",
          chunks: [],
          allowLoopback: true,
          usePlugins: true,
        }),
      ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });

      // HTTP 401 (retryable=false & token redacted), 429/502 (retryable=true), 302 redirect blocked
      await expect(
        new DifyOutputPlugin().push({
          baseUrl: `http://127.0.0.1:${port}`,
          datasetId: "ds-401",
          apiToken: "tok-secret-echo-401",
          documentName: "doc.md",
          chunks: [],
          allowLoopback: true,
          usePlugins: true,
        }),
      ).rejects.toSatisfy((err: { code?: string; retryable?: boolean; message?: string }) => {
        expect(err.code).toBe("KB_UNAVAILABLE");
        expect(err.retryable).toBe(false);
        expect(err.message).not.toContain("tok-secret-echo-401");
        return true;
      });
      await expect(
        new RagflowOutputPlugin().push({
          baseUrl: `http://127.0.0.1:${port}`,
          datasetId: "ds-429",
          documentName: "doc.md",
          chunks: [],
          allowLoopback: true,
          usePlugins: true,
        }),
      ).rejects.toMatchObject({ code: "KB_UNAVAILABLE", retryable: true });
      await expect(
        new RagflowOutputPlugin().push({
          baseUrl: `http://127.0.0.1:${port}`,
          datasetId: "ds-502",
          documentName: "doc.md",
          chunks: [],
          allowLoopback: true,
          usePlugins: true,
        }),
      ).rejects.toMatchObject({ code: "KB_UNAVAILABLE", retryable: true });
      await expect(
        new DifyOutputPlugin().push({
          baseUrl: `http://127.0.0.1:${port}`,
          datasetId: "ds-302",
          documentName: "doc.md",
          chunks: [],
          allowLoopback: true,
          usePlugins: true,
        }),
      ).rejects.toMatchObject({ code: "KB_UNAVAILABLE" });

      // CLI ragflow & static-site 端到端
      process.env.SPEC2AGENT_ALLOW_LOOPBACK_PUSH = "1";
      const mdFile = path.join(tmpDir, "rf.md");
      await fs.writeFile(mdFile, "# Guide\n\nGET /v1/ping\n", "utf8");
      const rfCli = await runCapture([
        "--workdir",
        tmpDir,
        "export-rag",
        "--input",
        mdFile,
        "--output",
        path.join(tmpDir, "out-rf"),
        "--use-plugins",
        "--target-plugin",
        "ragflow",
        "--target-url",
        `http://127.0.0.1:${port}`,
        "--dataset-id",
        "ds-ok",
        "--json",
      ]);
      expect(rfCli.code).toBe(0);
      expect(rfCli.json.data.targetPluginResult.pluginId).toBe("ragflow");

      const siteCli = await runCapture([
        "--workdir",
        tmpDir,
        "export-rag",
        "--input",
        mdFile,
        "--output",
        path.join(tmpDir, "out-site"),
        "--use-plugins",
        "--target-plugin",
        "static-site",
        "--json",
      ]);
      expect(siteCli.code).toBe(0);
      expect(siteCli.json.data.targetPluginResult.pluginId).toBe("static-site");
    } finally {
      if (prevPush === undefined) delete process.env.SPEC2AGENT_ALLOW_LOOPBACK_PUSH;
      else process.env.SPEC2AGENT_ALLOW_LOOPBACK_PUSH = prevPush;
    }

    // F-05 + F-08 + SEC-02: StaticSitePublishPlugin 默认 fail-closed、XSS 转义、CSP、previewHtml 校验与越界拒绝
    const sitePlugin = new StaticSitePublishPlugin();
    await expect(
      sitePlugin.publish({
        title: "Disabled By Default",
        outputDir: path.join(tmpDir, "disabled-site"),
        workdir: tmpDir,
        chunks: [],
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    const xssSite = await sitePlugin.publish({
      title: `API <script>alert("x")</script> & 'test'`,
      outputDir: path.join(tmpDir, "xss-site"),
      workdir: tmpDir,
      usePlugins: true,
      chunks: [
        {
          id: "c-<1>",
          text: `<script>alert(1)</script> & "quoted"`,
          tokenCount: 10,
          chunkType: "doc",
          sourcePath: "a.md",
          contentHash: "sha256:abc",
          endpoint: `GET /v1/<xss>`,
          chunkIndex: 0,
        },
      ],
    });
    const html = await fs.readFile(xssSite.indexPath, "utf8");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Content-Security-Policy");

    await expect(
      sitePlugin.publish({
        title: "Unsafe",
        outputDir: path.join(tmpDir, "unsafe-site"),
        workdir: tmpDir,
        chunks: [],
        usePlugins: true,
        previewHtml: `<html><script>alert(1)</script></html>`,
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(
      sitePlugin.publish({
        title: "CDN",
        outputDir: path.join(tmpDir, "cdn-site"),
        workdir: tmpDir,
        chunks: [],
        usePlugins: true,
        previewHtml: `<html><link rel="stylesheet" href="https://cdn.example.com/a.css"></html>`,
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(
      sitePlugin.publish({
        title: "Escape",
        outputDir: path.join(tmpDir, "..", "outside-site"),
        workdir: tmpDir,
        chunks: [],
        usePlugins: true,
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("3. Enforces plugin symlink/sandbox guards (F-05, F-07) and connector security/incremental semantics (F-10)", async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-outside-"));
    closables.push(() => fs.rm(outsideDir, { recursive: true, force: true }));
    const outsideScript = path.join(outsideDir, "evil.mjs");
    await fs.writeFile(outsideScript, "export default {};\n", "utf8");

    // Symlink entry 指向工作区外部 -> PERMISSION_DENIED (exit 8)
    const symPluginDir = path.join(tmpDir, "sym-plugins/bad-sym");
    await fs.mkdir(symPluginDir, { recursive: true });
    await fs.symlink(outsideScript, path.join(symPluginDir, "parser.mjs"));
    await fs.writeFile(
      path.join(symPluginDir, "spec2agent-plugin.json"),
      JSON.stringify({ id: "bad-sym", version: "1.0.0", kind: "parser", entry: "./parser.mjs" }),
      "utf8",
    );
    const sampleDoc = path.join(tmpDir, "doc.md");
    await fs.writeFile(sampleDoc, "# Hello\n", "utf8");

    const symCli = await runCapture([
      "--workdir",
      tmpDir,
      "parse",
      "--input",
      sampleDoc,
      "--use-plugins",
      "--plugin-dir",
      path.join(tmpDir, "sym-plugins"),
      "--plugin",
      "bad-sym",
      "--json",
    ]);
    expect(symCli.code).toBe(8);

    // 裸 --use-plugins 缺少 --plugin <id> 被拒绝；--plugin-dir 越界返回 exit 8
    const bareUsePlugins = await runCapture([
      "--workdir",
      tmpDir,
      "parse",
      "--input",
      sampleDoc,
      "--use-plugins",
      "--json",
    ]);
    expect(bareUsePlugins.code).toBe(2);

    const outsidePluginDirCli = await runCapture([
      "--workdir",
      tmpDir,
      "parse",
      "--input",
      sampleDoc,
      "--use-plugins",
      "--plugin-dir",
      outsideDir,
      "--plugin",
      "x",
      "--json",
    ]);
    expect(outsidePluginDirCli.code).toBe(8);

    // 畸形 manifest 与非法策略导出返回 INVALID_INPUT（而非 exit 1）
    const badShapeDir = path.join(tmpDir, "bad-plugins/bad-shape");
    await fs.mkdir(badShapeDir, { recursive: true });
    await fs.writeFile(
      path.join(badShapeDir, "parser.mjs"),
      `export default { id: "bad-shape", canHandle: () => true, parse: async () => ({}) };\n`,
      "utf8",
    );
    await fs.writeFile(
      path.join(badShapeDir, "spec2agent-plugin.json"),
      JSON.stringify({ id: "bad-shape", version: "1.0.0", kind: "parser", entry: "./parser.mjs" }),
      "utf8",
    );
    await expect(
      new InputPluginRegistry().loadFromDirectory({
        pluginDir: path.join(tmpDir, "bad-plugins"),
        workdir: tmpDir,
        usePlugins: true,
        pluginIds: ["bad-shape"],
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    // LocalDirConnector 越界、fetchItem 穿越与 streamItems 游标跳过
    expect(() => new LocalDirConnector(outsideDir, tmpDir)).toThrow();
    const docsDir = path.join(tmpDir, "docs");
    await fs.mkdir(docsDir, { recursive: true });
    await fs.writeFile(path.join(docsDir, "keep.md"), "hello", "utf8");
    const localConn = new LocalDirConnector(docsDir, tmpDir);
    await expect(localConn.fetchItem("../doc.md")).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const listed = await localConn.listItems();
    const skippedStream: string[] = [];
    for await (const it of localConn.streamItems({
      itemUpdatedAt: { "keep.md": listed[0]!.updatedAt },
    })) {
      skippedStream.push(it.id);
    }
    expect(skippedStream).toEqual([]);

    // WebUrlConnector / RssFeedConnector 拒绝非 http 与默认 loopback SSRF
    expect(() => new WebUrlConnector(["file:///etc/passwd"], tmpDir)).toThrow();
    expect(() => new RssFeedConnector("ftp://example.com/feed", tmpDir)).toThrow();
    const prevFetch = process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH;
    delete process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH;
    try {
      const webBlocked = new WebUrlConnector(["http://127.0.0.1:9/doc"], tmpDir);
      await expect(webBlocked.fetchItem("http://127.0.0.1:9/doc")).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
      });
      const rssBlocked = new RssFeedConnector("http://127.0.0.1:9/feed.xml", tmpDir);
      await expect(rssBlocked.listItems()).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
      });
    } finally {
      if (prevFetch === undefined) delete process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH;
      else process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH = prevFetch;
    }

    // F-10: ConnectorSyncRunner 毫秒时间戳比较不误跳过 + listItems 抛错后释放锁 + Atom 增量删
    let failList = true;
    const runner = new ConnectorSyncRunner();
    const tsConnector: Connector = {
      id: "ts-test",
      metadata: {
        id: "ts-test",
        displayName: "TS",
        authKind: "none",
        supportsStreaming: false,
        supportsIncrementalCursor: true,
      },
      async listItems() {
        if (failList) {
          failList = false;
          throw new Error("temporary list outage");
        }
        return [{ id: "a", title: "A", updatedAt: "2026-12-18T00:00:00.500Z" }];
      },
      async fetchItem(id) {
        return {
          id,
          title: "A",
          updatedAt: "2026-12-18T00:00:00.500Z",
          content: "updated",
          mimeType: "text/plain",
        };
      },
    };
    await expect(
      runner.runIncrementalSync({ connector: tsConnector, sourceKey: "s1" }),
    ).rejects.toThrow(/temporary list outage/);
    // 锁必须已释放，且 .500Z 晚于 Z 不应被字符串字典序误跳过
    const resync = await runner.runIncrementalSync({
      connector: tsConnector,
      sourceKey: "s1",
      cursor: { itemUpdatedAt: { a: "2026-12-18T00:00:00Z" }, knownIds: ["a"] },
    });
    expect(resync.syncedItems.map((i) => i.id)).toEqual(["a"]);
    expect(resync.skippedIds).toEqual([]);
  });

  it("4. Covers OutputDriverRegistry races (F-11), LocalOnnx (F-12), BM25/Planner/Chunker/Mock (F-13..F-16), and package parity (F-09, F-18)", async () => {
    // F-11: OutputDriverRegistry 并发代际保护、NaN 拦截、closeAll/evict
    let closedCount = 0;
    let releaseWrite!: () => void;
    const gate = new Promise<void>((r) => {
      releaseWrite = r;
    });
    const slowDriver: VectorOutputDriver = {
      engine: "qdrant",
      storeId: "s1",
      async write(req) {
        if (req.generation === 3) await gate;
        return {
          engine: "qdrant",
          storeId: req.storeId,
          generation: req.generation ?? 1,
          recordCount: 0,
          writtenPath: path.join(req.outputDir, "x.json"),
        };
      },
      close() {
        closedCount += 1;
      },
    };
    const factory = new OutputEngineFactory();
    expect(() => factory.create("unknown-db", "s1")).toThrow();
    const reg = new OutputDriverRegistry(factory);
    reg.registerDriver(slowDriver, 2);
    expect(() => reg.registerDriver(slowDriver, 1)).toThrow(/Stale driver generation/);
    expect(() => reg.registerDriver(slowDriver, Number.NaN)).toThrow(/Invalid generation/);
    const baseReq = {
      storeId: "s1",
      workdir: tmpDir,
      outputDir: tmpDir,
      chunks: [],
      embeddingResult: { modelId: null, dimensions: 0, embeddings: null, degraded: "bm25" as const },
    };
    const inFlight = reg.executeWrite("qdrant", { ...baseReq, generation: 3 });
    await expect(reg.executeWrite("qdrant", { ...baseReq, generation: 2 })).rejects.toThrow(
      /stale write generation/i,
    );
    releaseWrite();
    await inFlight;
    await reg.closeAll();
    expect(closedCount).toBe(1);

    // F-12: LocalOnnxEmbeddingStrategy 维度校验、异常包装与返回向量校验
    expect(() => new LocalOnnxEmbeddingStrategy({ dimensions: Number.NaN })).toThrow();
    const badCountOnnx = new LocalOnnxEmbeddingStrategy({
      runtime: { name: "bad", async embed() { return []; } },
    });
    await expect(badCountOnnx.embedBatch({ texts: ["a", "b"] })).rejects.toMatchObject({
      code: "KB_UNAVAILABLE",
    });
    const badValOnnx = new LocalOnnxEmbeddingStrategy({
      runtime: { name: "nan", async embed() { return [[1, Number.NaN]]; } },
    });
    await expect(badValOnnx.embedBatch({ texts: ["a"] })).rejects.toMatchObject({
      code: "KB_UNAVAILABLE",
    });
    const throwOnnx = new LocalOnnxEmbeddingStrategy({
      runtime: { name: "err", async embed() { throw new Error("onnx crashed"); } },
    });
    await expect(throwOnnx.embedBatch({ texts: ["a"] })).rejects.toMatchObject({
      code: "KB_UNAVAILABLE",
      retryable: true,
    });

    // F-13: InMemoryBm25Index 重复 chunkId 幂等更新与负 topK
    const bm25 = new InMemoryBm25Index();
    bm25.add({ chunkId: "c1", docId: "d1", domain: "api", chunkType: "doc", text: "alpha old", sourcePath: "a.md" });
    bm25.add({ chunkId: "c1", docId: "d1", domain: "api", chunkType: "doc", text: "beta fresh", sourcePath: "a.md" });
    expect(bm25.size).toBe(1);
    expect(bm25.search("alpha", { topK: 5 })).toEqual([]);
    expect(bm25.search("beta", { topK: 5 }).map((h) => h.chunkId)).toEqual(["c1"]);
    expect(bm25.search("beta", { topK: -1 })).toEqual([]);
    const bm25Strat = new InMemoryBm25RetrievalStrategy("beta");
    expect(
      bm25Strat.fuse(
        { keyword: [], vector: [], vectorAvailable: false },
        { topK: -1, keywordWeight: 0.3, rrfK: 60 },
      ).hits,
    ).toEqual([]);

    // F-14: RuleBasedQueryPlanner 正则范围修复、空查询短路、LLM rewrite 成功与异常回退
    const planner = new RuleBasedQueryPlanner();
    expect(planner.plan("").groups).toEqual([]);
    const rewritten = await planner.planWithOptionalRewrite("how to pay", {
      async completeOptional() {
        return {
          skipped: false as const,
          result: {
            text: "POST /v1/payments\ninvoice billing",
            model: "mock",
            providerId: "mock",
            traceId: "trace-1",
            tenant: "default",
            usage: { promptTokens: 1, completionTokens: 1 },
          },
        };
      },
    });
    expect(rewritten.rewritten).toBe(true);
    expect(rewritten.effectiveQuery).not.toContain("\n");
    const errRewrite = await planner.planWithOptionalRewrite("how to pay", {
      async completeOptional() {
        throw new Error("llm timeout");
      },
    });
    expect(errRewrite.rewritten).toBe(false);
    expect(errRewrite.rewriteSkippedReason).toContain("llm timeout");
    const plannedStrat = new PlannedRetrievalStrategy(rewritten);
    expect(plannedStrat.getPlan().rewritten).toBe(true);
    expect(
      plannedStrat.fuse(
        { keyword: [], vector: [], vectorAvailable: false },
        { topK: -2, keywordWeight: 0.3, rrfK: 60 },
      ).hits,
    ).toEqual([]);

    // F-15: ModuleAggregatedChunkingStrategy recursive 回退、previewCapChars 首块截断与 intel domain
    const modChunker = new ModuleAggregatedChunkingStrategy();
    const recOut = modChunker.splitWithDiagnostics("plain text without headings ".repeat(20), "p.txt", {
      domain: "intel",
      previewCapChars: 50,
    });
    expect(recOut.diagnostics.selectedTier).toBe("recursive");
    expect(recOut.diagnostics.truncated).toBe(true);
    expect(recOut.chunks[0]!.text.length).toBeLessThanOrEqual(50);
    expect(recOut.chunks[0]!.chunkType).toBe("patent");

    // F-16: SemanticBusinessMockGenStrategy 保留显式 media example、uuid format、maxLength 与非时间/ID 词
    const specPath = path.join(tmpDir, "hardening.json");
    const spec = makeMinimalSpec(specPath);
    await fs.writeFile(specPath, JSON.stringify(spec, null, 2), "utf8");
    const mockBundle = await new SemanticBusinessMockGenStrategy().generate(spec);
    const createEp = mockBundle.endpoints.find((e) => e.operationId === "createOrder")!;
    const ok200 = createEp.scenarios.find((s) => s.kind === "200")!.body as Record<string, unknown>;
    expect(String(ok200.orderId)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(ok200.customerEmail).toBe("ops-billing@acme-corp.example");
    expect(ok200.createdAt).toBe("2026-12-18T00:00:00Z");
    expect(ok200.format).not.toBe("2026-12-18T00:00:00Z");
    expect(ok200.fixedConst).toBe("LOCKED");
    expect(["free", "pro"]).toContain(ok200.tier);
    const reqEx = createEp.requestExample as Record<string, unknown>;
    expect(reqEx.customerEmail).toBe("ops-billing@acme-corp.example");
    expect(String(reqEx.traceId)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(String(reqEx.code).length).toBeLessThanOrEqual(6);
    expect(reqEx.format).not.toBe("2026-12-18T00:00:00Z");
    expect(reqEx.valid).not.toMatch(/_20261218_/);
    const explicitEp = mockBundle.endpoints.find((e) => e.operationId === "getExplicitMedia")!;
    const explicit200 = explicitEp.scenarios.find((s) => s.kind === "200")!.body as Record<string, unknown>;
    expect(explicit200.customerEmail).toBe("keep-media-example@exact.test");

    // F-09 + F-17 + F-18: package --base-url 凭证拦截、--clients 严格校验、无 npx -y、autoApprove=[]、parity 缺口检测
    const badBaseCli = await runCapture([
      "--workdir",
      tmpDir,
      "package",
      "--input",
      specPath,
      "--base-url",
      "https://user:secret@api.example.com",
      "--output",
      path.join(tmpDir, "pkg-bad-url"),
      "--json",
    ]);
    expect(badBaseCli.code).toBe(2);

    const badClientsCli = await runCapture([
      "--workdir",
      tmpDir,
      "package",
      "--input",
      specPath,
      "--clients",
      "all,bogus",
      "--output",
      path.join(tmpDir, "pkg-bad-clients"),
      "--json",
    ]);
    expect(badClientsCli.code).toBe(2);

    const subsetDir = path.join(tmpDir, "pkg-subset");
    const subsetCli = await runCapture([
      "--workdir",
      tmpDir,
      "package",
      "--input",
      specPath,
      "--clients",
      "dify,cursor",
      "--output",
      subsetDir,
      "--json",
    ]);
    expect(subsetCli.code).toBe(0);
    const cursorJson = JSON.parse(
      await fs.readFile(path.join(subsetDir, "cursor-mcp.json"), "utf8"),
    ) as { mcpServers: Record<string, { command: string; args: string[] }> };
    expect(cursorJson.mcpServers["hardening-api"]?.command).toBe("spec2agent");
    expect(Array.isArray(cursorJson.mcpServers["hardening-api"]?.args)).toBe(true);
    await expect(fs.stat(path.join(subsetDir, "vscode-mcp.json"))).rejects.toThrow();

    // verifySkillMcpParity 检出 missingInMcp 与 clientMismatches
    const fullTools = subsetCli.json.data.tools;
    const truncatedMcp = buildMcpServerConfigArtifact({
      slug: "hardening-api",
      apiSpec: spec,
      baseUrl: "http://127.0.0.1:3000",
      tools: fullTools.slice(0, 1),
    });
    const manifests = buildClientImportManifests({
      clients: ["dify", "vscode"],
      slug: "hardening-api",
      apiSpec: spec,
      baseUrl: "http://127.0.0.1:3000",
      tools: fullTools.slice(0, 1),
      mcpArtifact: truncatedMcp,
    });
    const parity = verifySkillMcpParity({
      expectedTools: fullTools,
      mcpArtifact: truncatedMcp,
      clientManifests: manifests,
    });
    expect(parity.ok).toBe(false);
    expect(parity.missingInMcp.length).toBe(1);
    expect(parity.clientMismatches.length).toBe(2);

    // CLI kb query --retrieval bm25-memory 端到端验证
    const kbMd = path.join(tmpDir, "kb-doc.md");
    await fs.writeFile(kbMd, "# Settlement\n\n## Reconcile\nPOST /v1/settlement/reconcile reconciles ledger.\n", "utf8");
    const dbPath = path.join(tmpDir, "kb.sqlite");
    const ing = await runCapture([
      "--workdir",
      tmpDir,
      "ingest",
      "--source",
      kbMd,
      "--domain",
      "api",
      "--db",
      dbPath,
      "--json",
    ]);
    expect(ing.code).toBe(0);
    const bm25Cli = await runCapture([
      "--workdir",
      tmpDir,
      "kb",
      "query",
      "--q",
      "settlement reconcile",
      "--domain",
      "api",
      "--db",
      dbPath,
      "--retrieval",
      "bm25-memory",
      "--json",
    ]);
    expect(bm25Cli.code).toBe(0);
    expect(bm25Cli.json.data.degraded).toBe("bm25");
    expect(bm25Cli.json.data.hits.length).toBeGreaterThan(0);
  });

  it("5. Verifies P2 polish: saveSnapshot ext guard, template sanitization, recall-test O3 flags, and Self-MCP/catalog parity", async () => {
    // saveSnapshot 拒绝越界/非法扩展名
    await expect(saveSnapshot(tmpDir, Buffer.from("hi"), "../../evil.js")).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });

    // StructuredConfigLogParserStrategy 忽略纯空白 [   ] 节头
    const iniPath = path.join(tmpDir, "empty-sec.ini");
    await fs.writeFile(iniPath, "[   ]\nGET /v1/health\n", "utf8");
    const parsedIni = await new StructuredConfigLogParserStrategy().parse({
      inputPath: iniPath,
      workdir: tmpDir,
      detectedFormat: "text",
      ocrMode: "off",
    });
    expect(parsedIni.markdown).not.toContain("## \n");
    expect(parsedIni.markdown).toContain("## General");

    // EnterpriseSkillTemplateStrategy 清洗换行、反引号与表格竖线
    const enterpriseMd = new EnterpriseSkillTemplateStrategy().renderSkillMarkdown({
      slug: "safe-api",
      title: "Bad\nTitle `inject` | pipe",
      version: "1.0\n2",
      description: "desc",
      baseUrl: "https://api.example.com",
      apiSpec: makeMinimalSpec(path.join(tmpDir, "s.json")),
      tools: [
        {
          name: "get_items",
          method: "GET",
          path: "/v1/items|bad\nline",
          description: "list `all` | items\nnext",
          parameters: [{ name: "q|1", location: "query", required: false, schema: { type: "string" } }],
          inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
        },
      ],
    });
    expect(enterpriseMd).toContain("# Bad Title 'inject' \\| pipe (Enterprise Skill Runbook)");
    expect(enterpriseMd).toContain("`/v1/items\\|bad line`");

    // Self-MCP 与 CORE_CLI_TOOL_CATALOG 描述完全一致，并映射 O3 可选参数（不含 --use-plugins）
    const skills = getEmbeddedCliSkills();
    expect(skills.length).toBe(SELF_MCP_TOOLS.length);
    for (const s of skills) {
      expect(SELF_MCP_TOOL_BY_NAME.get(s.mcpToolName)?.description).toBe(s.description);
    }
    const pkgArgv = SELF_MCP_TOOL_BY_NAME.get("spec2agent_package")!.toArgv({
      input: "a.json",
      output: "out",
      template: "enterprise",
      clients: ["dify", "vscode"],
    });
    expect(pkgArgv).toContain("--template=enterprise");
    expect(pkgArgv).toContain("--clients=dify,vscode");
    const queryArgv = SELF_MCP_TOOL_BY_NAME.get("spec2agent_kb_query")!.toArgv({
      q: "hello",
      embeddingEngine: "local-onnx",
      retrieval: "planned",
    });
    expect(queryArgv).toContain("--embedding-engine=local-onnx");
    expect(queryArgv).toContain("--retrieval=planned");

    // kb recall-test 支持 --embedding-engine local-onnx --chunker module
    const kbMd = path.join(tmpDir, "recall-doc.md");
    await fs.writeFile(kbMd, "# Billing\n\n## Refund\nPOST /v1/refunds issues a refund.\n", "utf8");
    const dbPath = path.join(tmpDir, "recall.sqlite");
    const ing = await runCapture([
      "--workdir",
      tmpDir,
      "ingest",
      "--source",
      kbMd,
      "--domain",
      "api",
      "--db",
      dbPath,
      "--chunker",
      "module",
      "--embedding-engine",
      "local-onnx",
      "--json",
    ]);
    expect(ing.code).toBe(0);
    const qaPath = path.join(tmpDir, "qa.jsonl");
    await fs.writeFile(
      qaPath,
      `${JSON.stringify({ question: "refund endpoint", expected: { sources: ["recall-doc.md"] } })}\n`,
      "utf8",
    );
    const recCli = await runCapture([
      "--workdir",
      tmpDir,
      "kb",
      "recall-test",
      "--domain",
      "api",
      "--dataset",
      qaPath,
      "--db",
      dbPath,
      "--chunker",
      "module",
      "--embedding-engine",
      "local-onnx",
      "--json",
    ]);
    expect(recCli.code).toBe(0);
    expect(recCli.json.data.degraded).toBeNull();
    expect(recCli.json.data.metrics.hitRate).toBe(1);
  });
});
