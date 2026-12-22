import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EnterpriseSkillTemplateStrategy } from "../../src/assets/packager/enterprise-skill-template.js";
import { runPackagePipeline } from "../../src/assets/packager/package-pipeline.js";
import { StructuredConfigLogParserStrategy } from "../../src/ingestion/doc-parser/parsers/structured-log-parser.js";
import {
  createDefaultParserRegistry,
  runParsePipeline,
} from "../../src/ingestion/doc-parser/parse-pipeline.js";
import type { ApiSpecIR } from "../../src/ir/api-spec-ir.js";
import { ModuleAggregatedChunkingStrategy } from "../../src/knowledge/chunker/module-aggregated-chunker.js";
import { LocalSqliteFtsDriver } from "../../src/knowledge/driver/local-sqlite-fts-driver.js";
import { LocalOnnxEmbeddingStrategy } from "../../src/knowledge/embedding/local-onnx-embedding-strategy.js";
import { runRecallTest } from "../../src/knowledge/eval/recall-service.js";
import { runExportRagPipeline } from "../../src/knowledge/exporter/export-rag-pipeline.js";
import {
  InMemoryBm25Index,
  InMemoryBm25RetrievalStrategy,
  PlannedRetrievalStrategy,
  RuleBasedQueryPlanner,
  runKbQuery,
} from "../../src/knowledge/retrieval/index.js";
import { LlmAdapterFacade } from "../../src/llm/adapter-facade.js";
import { SemanticBusinessMockGenStrategy } from "../../src/verification/index.js";
import { runCapture } from "../helpers-cli.js";

function makeSampleSpec(sourcePath: string): ApiSpecIR {
  return {
    openapi: "3.0.3",
    info: {
      title: "Acme Billing API",
      version: "2.1.0",
      description: "Orders, payments, and customer billing endpoints",
    },
    paths: {
      "/v1/orders": {
        post: {
          operationId: "createOrder",
          tags: ["orders"],
          summary: "Create a billing order",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    customerEmail: { type: "string" },
                    currency: { type: "string" },
                    amount: { type: "number" },
                  },
                  required: ["customerEmail", "amount"],
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Order created",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      orderId: { type: "string" },
                      customerEmail: { type: "string" },
                      amount: { type: "number" },
                      status: { type: "string" },
                      createdAt: { type: "string" },
                      fixedTag: { type: "string", example: "keep-explicit-example" },
                    },
                  },
                },
              },
            },
          },
        },
        get: {
          operationId: "listOrders",
          tags: ["orders"],
          summary: "List billing orders",
          responses: {
            "200": {
              description: "Order list",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      totalCount: { type: "integer" },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/v1/invoices/{invoiceId}": {
        get: {
          operationId: "getInvoice",
          tags: ["invoices"],
          summary: "Fetch invoice by id",
          parameters: [
            { name: "invoiceId", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Invoice detail",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      invoiceId: { type: "string" },
                      currency: { type: "string" },
                      totalPrice: { type: "number" },
                    },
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
        Order: {
          type: "object",
          properties: {
            orderId: { type: "string" },
            amount: { type: "number" },
          },
        },
      },
    },
    provenance: {
      artifactId: "spec-acme-billing",
      sourcePath,
      contentHash: `sha256:${"b".repeat(64)}`,
      producer: "tc22-test",
      producedAt: "2026-12-18T00:00:00Z",
      pageOrLineRef: "L1",
    },
  };
}

describe("TC-22 Optional Wave O3 / O05 — 6 Strategy Extensions & Local RAG Increments", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc22-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("1. Hot-swaps ParserStrategy with StructuredConfigLogParserStrategy through runParsePipeline", async () => {
    const iniPath = path.join(tmpDir, "gateway.ini");
    await fs.writeFile(
      iniPath,
      [
        "[orders]",
        "owner = billing-team",
        "GET /v1/orders List all orders",
        "POST /v1/orders Create new order",
        "",
        "[invoices]",
        "GET /v1/invoices/{id} Fetch invoice detail",
      ].join("\n"),
      "utf8",
    );

    const registry = createDefaultParserRegistry();
    registry.registerExtension(".ini", "text");
    registry.register(new StructuredConfigLogParserStrategy(), { role: "type-default" });

    const outDir = path.join(tmpDir, "parsed");
    const result = await runParsePipeline(
      {
        inputPath: iniPath,
        workdir: tmpDir,
        emit: "openapi",
        ocrMode: "off",
        outputDir: outDir,
      },
      registry,
    );

    expect(result.engineId).toBe("structured-config-log");
    expect(result.document.sourceFormat).toBe("text");
    expect(result.document.sections.length).toBeGreaterThanOrEqual(2);
    expect(result.apiSpec?.paths["/v1/orders"]?.get).toBeDefined();
    expect(result.apiSpec?.paths["/v1/orders"]?.post).toBeDefined();
    expect(result.apiSpec?.paths["/v1/invoices/{id}"]?.get).toBeDefined();
  });

  it("2. Hot-swaps ChunkingStrategy (ModuleAggregated) & EmbeddingStrategy (LocalOnnx) offline + F10 Chinese/English recall", async () => {
    const specPath = path.join(tmpDir, "billing.json");
    await fs.writeFile(specPath, JSON.stringify(makeSampleSpec(specPath), null, 2), "utf8");

    // 禁止远程模型 URI（零公网外呼）
    expect(
      () => new LocalOnnxEmbeddingStrategy({ modelPath: "https://huggingface.co/BAAI/bge-small-zh" }),
    ).toThrow(/forbids remote model URI/i);

    // strictOnnx 模式缺少模型时显式报错 KB_UNAVAILABLE
    const strict = new LocalOnnxEmbeddingStrategy({
      modelPath: path.join(tmpDir, "missing-model"),
      strictOnnx: true,
    });
    await expect(strict.embedBatch({ texts: ["hello"] })).rejects.toMatchObject({
      code: "KB_UNAVAILABLE",
    });

    // 自定义注入本地 ONNX 运行时验证
    const injected = new LocalOnnxEmbeddingStrategy({
      modelId: "bge-small-zh-onnx",
      runtime: {
        name: "mock-onnx-session",
        async embed(texts) {
          return texts.map(() => [0.6, 0.8]);
        },
      },
    });
    const injectedRes = await injected.embedBatch({ texts: ["测试嵌入"] });
    expect(injectedRes.degraded).toBeNull();
    expect(injectedRes.embeddings).toEqual([[0.6, 0.8]]);

    // 零依赖离线本地稠密编码器 + ModuleAggregatedChunkingStrategy 端到端 export-rag
    const localOnnx = new LocalOnnxEmbeddingStrategy({ dimensions: 128 });
    const moduleChunker = new ModuleAggregatedChunkingStrategy();
    const exportDir = path.join(tmpDir, "rag-out");
    const exportRes = await runExportRagPipeline({
      inputPath: specPath,
      workdir: tmpDir,
      emit: "both",
      outputDir: exportDir,
      withRetrievalHints: true,
      chunker: moduleChunker,
      embeddingStrategy: localOnnx,
    });

    expect(exportRes.degraded).toBeNull();
    // 2 个业务模块（invoices, orders）+ 1 个模型汇总块 = 3 块
    expect(exportRes.chunkCount).toBe(3);
    expect(exportRes.writtenFiles.some((f) => f.endsWith("chroma.json"))).toBe(true);
    expect(exportRes.writtenFiles.some((f) => f.endsWith("chunks.jsonl"))).toBe(true);

    // F10 中英文混合召回验收（全离线向量 + BM25 融合）
    const dbPath = path.join(tmpDir, "local-onnx-kb.sqlite");
    const driver = new LocalSqliteFtsDriver(dbPath, tmpDir);
    try {
      const zhDoc = path.join(tmpDir, "zh-guide.md");
      const zhText = [
        "# 订单支付接口指南",
        "",
        "## 创建订单",
        "调用 POST /v1/orders 创建账单订单并支持多币种结算与回调验签。",
        "",
        "## 发票查询",
        "调用 GET /v1/invoices/{invoiceId} 按发票编号查询电子发票明细。",
      ].join("\n");
      await fs.writeFile(zhDoc, zhText, "utf8");

      const ing = await driver.ingest(
        {
          domain: "api",
          sourcePath: zhDoc,
          rawContent: zhText,
          processConfig: {
            parentChild: false,
            withRetrievalHints: true,
            embeddingModelId: localOnnx.modelId,
          },
        },
        localOnnx,
        moduleChunker,
      );
      expect(ing.degraded).toBeNull();

      const report = await runRecallTest({
        driver,
        embedding: localOnnx,
        chunker: moduleChunker,
        domain: "api",
        dataset: [
          {
            question: "如何创建账单订单",
            expected: { chunkIds: [], sources: [], evidence: ["POST /v1/orders"] },
          },
          {
            question: "电子发票明细查询接口",
            expected: { chunkIds: [], sources: [], evidence: ["GET /v1/invoices"] },
          },
        ],
      });
      expect(report.degraded).toBeNull();
      expect(report.metrics.hitRate).toBe(1);
    } finally {
      await driver.close();
    }
  });

  it("3. Validates RuleBasedQueryPlanner (fts/vector/hybrid + optional rewrite) & PlannedRetrievalStrategy", async () => {
    const planner = new RuleBasedQueryPlanner();

    const ftsPlan = planner.plan('GET /v1/orders "createOrder"');
    expect(ftsPlan.mode).toBe("fts");
    expect(ftsPlan.anchors).toEqual(expect.arrayContaining(["createOrder", "GET /v1/orders"]));

    const vecPlan = planner.plan("how does customer billing workflow handle settlement");
    expect(vecPlan.mode).toBe("vector");
    expect(vecPlan.anchors).toEqual([]);

    const hybridPlan = planner.plan("how to retry POST /v1/orders when timeout happens");
    expect(hybridPlan.mode).toBe("hybrid");
    expect(hybridPlan.groups.map((g) => g.kind)).toEqual(["fts", "vector"]);

    // 无 LLM Key 时 planWithOptionalRewrite 静默跳过改写
    const noRewrite = await planner.planWithOptionalRewrite(
      "how to call createOrder",
      new LlmAdapterFacade(),
    );
    expect(noRewrite.rewritten).toBe(false);
    expect(noRewrite.effectiveQuery).toBe("how to call createOrder");

    // PlannedRetrievalStrategy 端到端热替换默认检索策略
    const dbPath = path.join(tmpDir, "planned-kb.sqlite");
    const driver = new LocalSqliteFtsDriver(dbPath, tmpDir);
    const localOnnx = new LocalOnnxEmbeddingStrategy({ dimensions: 64 });
    const chunker = new ModuleAggregatedChunkingStrategy();
    try {
      const specPath = path.join(tmpDir, "billing.json");
      const spec = makeSampleSpec(specPath);
      await driver.ingest(
        {
          domain: "api",
          sourcePath: specPath,
          rawContent: spec,
          processConfig: { parentChild: false, withRetrievalHints: true },
        },
        localOnnx,
        chunker,
      );

      const plannedRes = await runKbQuery({
        driver,
        embedding: localOnnx,
        strategy: new PlannedRetrievalStrategy('POST /v1/orders "createOrder"'),
        query: 'POST /v1/orders "createOrder"',
        domain: "api",
        topK: 2,
      });
      expect(plannedRes.hits.length).toBeGreaterThan(0);
      expect(plannedRes.hits[0]?.text).toContain("createOrder");
      expect(plannedRes.citations.length).toBe(plannedRes.hits.length);

      // InMemoryBm25RetrievalStrategy 热替换默认策略
      const memBm25Res = await runKbQuery({
        driver,
        strategy: new InMemoryBm25RetrievalStrategy("invoice detail"),
        query: "invoice detail",
        domain: "api",
        topK: 2,
      });
      expect(memBm25Res.degraded).toBe("bm25");
      expect(memBm25Res.hits[0]?.text).toContain("getInvoice");
    } finally {
      await driver.close();
    }
  });

  it("4. Meets 10,000-chunk InMemoryBm25Index p95 < 50ms latency benchmark (English + CJK)", () => {
    const index = new InMemoryBm25Index();
    const docs = Array.from({ length: 10_000 }, (_, i) => ({
      chunkId: `chunk-${i}`,
      docId: `doc-${i % 200}`,
      domain: i % 5 === 0 ? "design" : "api",
      chunkType: "endpoint",
      text:
        i === 7777
          ? "POST /v1/settlement/reconcile 跨境结算对账单生成接口 exact_anchor_token_7777"
          : `Endpoint ${i} service module_${i % 50} handles payload validation and webhook dispatch 常规业务接口文档`,
      sourcePath: `specs/mod_${i % 50}.json`,
    }));
    index.addMany(docs);
    expect(index.size).toBe(10_000);

    const queries = [
      "exact_anchor_token_7777",
      "跨境结算对账单",
      "module_12 webhook dispatch",
      "POST /v1/settlement/reconcile",
      "payload validation endpoint",
    ];
    const latenciesMs: number[] = [];
    for (let round = 0; round < 20; round += 1) {
      const q = queries[round % queries.length]!;
      const t0 = performance.now();
      const hits = index.search(q, { domain: "api", topK: 5 });
      const elapsed = performance.now() - t0;
      latenciesMs.push(elapsed);
      expect(hits.length).toBeGreaterThan(0);
      if (q === "exact_anchor_token_7777" || q === "跨境结算对账单") {
        expect(hits[0]?.chunkId).toBe("chunk-7777");
      }
    }

    latenciesMs.sort((a, b) => a - b);
    const p95 = latenciesMs[Math.min(latenciesMs.length - 1, Math.floor(latenciesMs.length * 0.95))]!;
    expect(p95).toBeLessThan(50);
  });

  it("5. Hot-swaps MockGenStrategy (SemanticBusiness) & SkillTemplateStrategy (Enterprise) via API and CLI", async () => {
    const specPath = path.join(tmpDir, "billing.json");
    const spec = makeSampleSpec(specPath);
    await fs.writeFile(specPath, JSON.stringify(spec, null, 2), "utf8");

    // SemanticBusinessMockGenStrategy 直接调用
    const mockStrategy = new SemanticBusinessMockGenStrategy();
    const bundle = await mockStrategy.generate(spec);
    expect(bundle.mockSetsPerEndpoint).toBe(3);
    const createEp = bundle.endpoints.find((e) => e.operationId === "createOrder")!;
    const okBody = createEp.scenarios.find((s) => s.kind === "200")!.body as Record<string, unknown>;
    expect(okBody.customerEmail).toBe("ops-billing@acme-corp.example");
    expect(okBody.status).toBe("active");
    expect(okBody.amount).toBe(199.95);
    // 显式 example 优先级不被覆盖
    expect(okBody.fixedTag).toBe("keep-explicit-example");

    // EnterpriseSkillTemplateStrategy 直接调用
    const pkgOut = path.join(tmpDir, "enterprise-pkg");
    const pkgRes = await runPackagePipeline({
      inputPath: specPath,
      workdir: tmpDir,
      outputDir: pkgOut,
      emitSkill: true,
      emitMcp: true,
      strategy: new EnterpriseSkillTemplateStrategy(),
    });
    expect(pkgRes.strategyId).toBe("enterprise-skill-template");
    const skillMd = await fs.readFile(path.join(pkgOut, "SKILL.md"), "utf8");
    expect(skillMd).toContain("Enterprise Governance & Pre-Flight Checklist");
    expect(skillMd).toContain("Error Handling Matrix");

    // CLI 端到端验证 --strategy semantic / --template enterprise / --chunker module / --embedding-engine local-onnx / --retrieval planned
    const mockCli = await runCapture([
      "--workdir",
      tmpDir,
      "gen-mock",
      "--input",
      specPath,
      "--strategy",
      "semantic",
      "--json",
    ]);
    expect(mockCli.code).toBe(0);
    expect(mockCli.json.data.strategyId).toBe("semantic-business-mock");

    const pkgCli = await runCapture([
      "--workdir",
      tmpDir,
      "package",
      "--input",
      specPath,
      "--template",
      "enterprise",
      "--output",
      path.join(tmpDir, "cli-pkg"),
      "--json",
    ]);
    expect(pkgCli.code).toBe(0);
    expect(pkgCli.json.data.strategyId).toBe("enterprise-skill-template");

    const ingCli = await runCapture([
      "--workdir",
      tmpDir,
      "ingest",
      "--source",
      specPath,
      "--domain",
      "api",
      "--chunker",
      "module",
      "--embedding-engine",
      "local-onnx",
      "--json",
    ]);
    expect(ingCli.code).toBe(0);
    expect(ingCli.json.data.degraded).toBeNull();

    const queryCli = await runCapture([
      "--workdir",
      tmpDir,
      "kb",
      "query",
      "--q",
      'POST /v1/orders "createOrder"',
      "--domain",
      "api",
      "--embedding-engine",
      "local-onnx",
      "--retrieval",
      "planned",
      "--json",
    ]);
    expect(queryCli.code).toBe(0);
    expect(queryCli.json.data.hits.length).toBeGreaterThan(0);
  });
});
