#!/usr/bin/env node
/**
 * Source-of-Truth generator for the Spec2Agent website.
 *
 * Scans the repository source code (`package.json`, `src/ingestion/doc-parser/registry.ts`,
 * `src/mcp/tool-registry.ts`, `src/cli/commands/*.ts`) AND, when the root CLI (`dist/`)
 * is built, executes real `bin/spec2agent` commands against `website/fixtures/` to refresh:
 *   - website/src/data/site-truth.json
 *   - website/src/data/captured-cli-outputs.json
 *   - website/src/data/hero-outputs.json
 *   - website/src/data/ir-outputs.json (lightweight landing-page IR showcase subset)
 *
 * Also syncs static metadata/version strings in website/index.html and website/playground.html.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEBSITE_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(WEBSITE_ROOT, "..");
const BIN_PATH = path.join(REPO_ROOT, "bin", "spec2agent");
const DIST_ENTRY = path.join(REPO_ROOT, "dist", "index.js");
const FIXTURES_DIR = path.join(WEBSITE_ROOT, "fixtures");
const DATA_DIR = path.join(WEBSITE_ROOT, "src", "data");

const CAPTURED_OUT = path.join(DATA_DIR, "captured-cli-outputs.json");
const HERO_OUT = path.join(DATA_DIR, "hero-outputs.json");
const IR_OUT = path.join(DATA_DIR, "ir-outputs.json");
const TRUTH_OUT = path.join(DATA_DIR, "site-truth.json");
const COMMAND_DOCS_OUT = path.join(DATA_DIR, "command-docs.json");

function readUtf8(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function safeJsonParse(raw, fallback = null) {
  if (!raw || typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

// 1. Scan package.json
const rootPkg = safeJsonParse(readUtf8("package.json"), {});
const version = rootPkg.version || "0.1.0";
const license = rootPkg.license || "MIT";
const nodeEngineRaw = rootPkg.engines?.node || ">=22.13.0";
const nodeMinShort = nodeEngineRaw.replace(/^>=/, "").replace(/\.0$/, "");

// 2. Scan src/ingestion/doc-parser/registry.ts for all registered file extensions
const registrySrc = readUtf8("src/ingestion/doc-parser/registry.ts");
const allExtensions = [
  ...new Set((registrySrc.match(/"\.[a-z0-9]+"/gi) || []).map((s) => s.replaceAll('"', "").toLowerCase())),
];

const EXT_GROUPS = {
  api: [".yaml", ".yml", ".json"],
  pdf: [".pdf"],
  office: [".docx", ".doc", ".docm", ".xlsx", ".xls", ".xlsm", ".pptx", ".ppt", ".rtf", ".odt", ".ods", ".odp", ".epub"],
  markup: [".md", ".markdown", ".html", ".htm", ".xml", ".csv", ".ipynb", ".msg"],
  archives: [".zip"],
  images: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff"],
  audio: [".mp3", ".wav", ".m4a", ".flac", ".ogg"],
};
const pickExts = (list) => list.filter((e) => allExtensions.includes(e));

// 3. Scan src/mcp/tool-registry.ts for exact MCP tool list
const mcpRegistrySrc = readUtf8("src/mcp/tool-registry.ts");
const mcpTools = [...new Set([...mcpRegistrySrc.matchAll(/name:\s*"(spec2agent_[a-z0-9_]+)"/g)].map((m) => m[1]))];

// 4. Scan src/cli/commands/package-cmd.ts for Tier-1 clients
const packageCmdSrc = readUtf8("src/cli/commands/package-cmd.ts");
const clientLabelMap = {
  claude: "Claude Code",
  vscode: "VS Code",
  cursor: "Cursor",
  codex: "Codex",
  dify: "Dify",
  github: "GitHub",
};
const clientsMatch = packageCmdSrc.match(/--clients\s+([a-z,]+)\|all/);
const clientKeys = clientsMatch ? clientsMatch[1].split(",") : Object.keys(clientLabelMap);
const tier1Clients = clientKeys.map((k) => clientLabelMap[k] || k);

// 5. Scan src/cli/commands/read-code-cmd.ts for supported code languages
const readCodeSrc = readUtf8("src/cli/commands/read-code-cmd.ts");
const langMatch = readCodeSrc.match(/--lang\s+([a-z|]+)/);
const rawLangs = langMatch ? langMatch[1].split("|").filter((l) => !["auto", "other"].includes(l)) : ["ts", "js", "python", "go"];
const langLabelMap = {
  ts: "TypeScript (.ts/.d.ts)",
  js: "JavaScript (.js)",
  python: "Python (.py/.pyi)",
  go: "Go (.go)",
};
const codeLanguages = rawLangs.map((l) => langLabelMap[l] || l);

// 6. Execute real bin/spec2agent against website/fixtures/ if root CLI dist/ is present
let capturedFromRealBin = false;
let capturedOutputs = fs.existsSync(CAPTURED_OUT)
  ? safeJsonParse(fs.readFileSync(CAPTURED_OUT, "utf8"), {})
  : {};

if (fs.existsSync(DIST_ENTRY) && fs.existsSync(BIN_PATH) && fs.existsSync(FIXTURES_DIR)) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-site-truth-"));
  const workDir = path.join(tmpDir, "work");
  fs.mkdirSync(workDir, { recursive: true });

  for (const f of fs.readdirSync(FIXTURES_DIR)) {
    fs.copyFileSync(path.join(FIXTURES_DIR, f), path.join(workDir, f));
  }

  const sanitize = (str) => {
    if (!str) return "";
    return str
      .replaceAll(workDir, ".")
      .replaceAll(tmpDir, "/tmp/spec2agent-capture")
      .replaceAll(REPO_ROOT, ".")
      .replace(/tmp-spec2agent-site-(?:truth|capture)-[A-Za-z0-9_-]+-work/g, "spec2agent-fixture-work")
      .replace(/"traceId":"[0-9a-f-]+"/g, '"traceId":"captured-trace-0001"')
      .replace(/"traceId":\s*"[0-9a-f-]+"/g, '"traceId": "captured-trace-0001"')
      .replace(/"durationMs":\d+/g, '"durationMs":0')
      .replace(/"duration_ms":\d+/g, '"duration_ms":0')
      .trimEnd();
  };

  const runCliRaw = (args) => {
    try {
      const stdout = execFileSync(process.execPath, ["--no-warnings", BIN_PATH, ...args], {
        cwd: workDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30000,
      });
      return { exitCode: 0, stdout: sanitize(stdout), stderr: "" };
    } catch (err) {
      return {
        exitCode: typeof err.status === "number" ? err.status : 1,
        stdout: sanitize(err.stdout?.toString("utf8") || ""),
        stderr: sanitize(err.stderr?.toString("utf8") || ""),
      };
    }
  };

  const capture = (displayArgs, baseArgs) => {
    const wdArgs = [...baseArgs, "--workdir", "."];
    const dryArgs = baseArgs.includes("--dry-run") ? wdArgs : [...wdArgs, "--dry-run"];
    const textRes = runCliRaw(wdArgs);
    const jsonRes = runCliRaw([...wdArgs, "--json"]);
    const ndjsonRes = runCliRaw([...wdArgs, "--ndjson"]);
    const dryTextRes = runCliRaw(dryArgs);
    const dryJsonRes = runCliRaw([...dryArgs, "--json"]);
    const dryNdjsonRes = runCliRaw([...dryArgs, "--ndjson"]);
    const textBody = textRes.stdout || textRes.stderr || "";
    const jsonBody = jsonRes.stdout || jsonRes.stderr || "{}";
    const ndjsonBody = ndjsonRes.stdout || ndjsonRes.stderr || "";
    const dryTextBody = dryTextRes.stdout || dryTextRes.stderr || "";
    const dryJsonBody = dryJsonRes.stdout || dryJsonRes.stderr || "{}";
    const dryNdjsonBody = dryNdjsonRes.stdout || dryNdjsonRes.stderr || "";
    return {
      args: displayArgs,
      exitCode: textRes.exitCode,
      textLines: textBody ? textBody.split(/\r?\n/) : [],
      jsonText: jsonBody,
      ndjsonLines: ndjsonBody ? ndjsonBody.split(/\r?\n/).filter(Boolean) : [],
      dryRunExitCode: dryTextRes.exitCode,
      dryRunTextLines: dryTextBody ? dryTextBody.split(/\r?\n/) : [],
      dryRunJsonText: dryJsonBody,
      dryRunNdjsonLines: dryNdjsonBody ? dryNdjsonBody.split(/\r?\n/).filter(Boolean) : [],
    };
  };

  try {
    const nextCaptured = {
      parse: capture(
        "--input payments-openapi.yaml --emit ir --output ./out/parse",
        ["parse", "--input", "payments-openapi.yaml", "--emit", "ir", "--output", "./out/parse"]
      ),
      "read-code": capture(
        "--entry payments.ts --lang ts --emit all --with-call-graph --with-mindmap --out-dir ./out/code",
        ["read-code", "--entry", "payments.ts", "--lang", "ts", "--emit", "all", "--with-call-graph", "--with-mindmap", "--out-dir", "./out/code"]
      ),
      "export-rag": capture(
        "--input payments-openapi.yaml --output ./out/rag --emit both --domain api",
        ["export-rag", "--input", "payments-openapi.yaml", "--output", "./out/rag", "--emit", "both", "--domain", "api"]
      ),
      ingest: capture(
        "--source payments-openapi.yaml --domain api --driver local-sqlite --db ./out/kb.sqlite",
        ["ingest", "--source", "payments-openapi.yaml", "--domain", "api", "--driver", "local-sqlite", "--db", "./out/kb.sqlite"]
      ),
      "kb sync": capture(
        "--target ./out/kb-sync --domain api --driver local-sqlite --db ./out/kb.sqlite",
        ["kb", "sync", "--target", "./out/kb-sync", "--domain", "api", "--driver", "local-sqlite", "--db", "./out/kb.sqlite"]
      ),
      "kb query": capture(
        '--q "refund idempotency" --domain api --driver local-sqlite --db ./out/kb.sqlite --top-k 3',
        ["kb", "query", "--q", "refund idempotency", "--domain", "api", "--driver", "local-sqlite", "--db", "./out/kb.sqlite", "--top-k", "3"]
      ),
      "kb recall-test": capture(
        "--dataset payments-qa.jsonl --domain api --driver local-sqlite --db ./out/kb.sqlite --with-attribution",
        ["kb", "recall-test", "--dataset", "payments-qa.jsonl", "--domain", "api", "--driver", "local-sqlite", "--db", "./out/kb.sqlite", "--with-attribution"]
      ),
      "kb serve-dify": capture(
        "--host 127.0.0.1 --port 3810 --driver local-sqlite --db ./out/kb.sqlite --dry-run",
        ["kb", "serve-dify", "--host", "127.0.0.1", "--port", "3810", "--driver", "local-sqlite", "--db", "./out/kb.sqlite", "--dry-run"]
      ),
      package: capture(
        "--input payments-openapi.yaml --output ./out/assets --name payments-api --clients claude,vscode,cursor,codex,dify,github",
        ["package", "--input", "payments-openapi.yaml", "--output", "./out/assets", "--name", "payments-api", "--clients", "claude,vscode,cursor,codex,dify,github"]
      ),
      preview: capture(
        "--input payments-openapi.yaml --output ./out/preview --renderer scalar --lang en",
        ["preview", "--input", "payments-openapi.yaml", "--output", "./out/preview", "--renderer", "scalar", "--lang", "en"]
      ),
      lint: capture(
        "--input payments-openapi.yaml --engine builtin",
        ["lint", "--input", "payments-openapi.yaml", "--engine", "builtin"]
      ),
      "gen-mock": capture(
        "--input payments-openapi.yaml --output ./out/mock --strategy semantic",
        ["gen-mock", "--input", "payments-openapi.yaml", "--output", "./out/mock", "--strategy", "semantic"]
      ),
      "gen-eval": capture(
        "--input payments-openapi.yaml --output ./out/eval --target mock",
        ["gen-eval", "--input", "payments-openapi.yaml", "--output", "./out/eval", "--target", "mock"]
      ),
      mcp: capture(
        "--transport stdio --tool-mode individual --dry-run",
        ["mcp", "--transport", "stdio", "--tool-mode", "individual", "--dry-run"]
      ),
      doctor: capture("", ["doctor"]),
      "exit-codes": capture("", ["exit-codes"]),
      publish: capture("", ["publish"]),
      describe: capture("", ["describe"]),
    };

    capturedOutputs = nextCaptured;
    capturedFromRealBin = true;

    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CAPTURED_OUT, JSON.stringify(capturedOutputs) + "\n", "utf8");

    const heroOutputs = {
      ingest: {
        args: capturedOutputs.ingest.args,
        exitCode: capturedOutputs.ingest.exitCode,
        textLines: capturedOutputs.ingest.textLines,
      },
      "gen-eval": {
        args: capturedOutputs["gen-eval"].args,
        exitCode: capturedOutputs["gen-eval"].exitCode,
        textLines: capturedOutputs["gen-eval"].textLines,
      },
      mcp: {
        args: capturedOutputs.mcp.args,
        exitCode: capturedOutputs.mcp.exitCode,
        textLines: capturedOutputs.mcp.textLines,
      },
      "kb query": {
        args: capturedOutputs["kb query"].args,
        exitCode: capturedOutputs["kb query"].exitCode,
        textLines: capturedOutputs["kb query"].textLines,
      },
    };
    fs.writeFileSync(HERO_OUT, JSON.stringify(heroOutputs) + "\n", "utf8");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 7. Build lightweight ir-outputs.json for the landing page (avoids bundling 150 KB full capture)
const parseData = safeJsonParse(capturedOutputs.parse?.jsonText)?.data || {};
const readCodeData = safeJsonParse(capturedOutputs["read-code"]?.jsonText)?.data || {};
const ragData = safeJsonParse(capturedOutputs["export-rag"]?.jsonText)?.data || {};

const irOutputs = {
  apispec: {
    source: "captured-cli-outputs.json · parse.data.apiSpec",
    payload: {
      openapi: parseData.apiSpec?.openapi || "3.0.3",
      info: {
        title: parseData.apiSpec?.info?.title,
        version: parseData.apiSpec?.info?.version,
        "x-provenance": parseData.apiSpec?.info?.["x-provenance"],
      },
      servers: parseData.apiSpec?.servers || [],
      paths: parseData.apiSpec?.paths?.["/v2/payments"]
        ? { "/v2/payments": parseData.apiSpec.paths["/v2/payments"] }
        : {},
    },
  },
  document: {
    source: "captured-cli-outputs.json · parse.data.document",
    payload: {
      docId: parseData.document?.docId,
      sourceFormat: parseData.document?.sourceFormat,
      classification: parseData.document?.classification,
      sections: (parseData.document?.sections || []).slice(0, 1).map((s) => ({
        id: s.id,
        title: s.title,
        level: s.level,
        pageOrLineRef: s.pageOrLineRef,
      })),
      extractedEndpoints: parseData.document?.extractedEndpoints || [],
      provenance: parseData.document?.provenance,
    },
  },
  callgraph: {
    source: "captured-cli-outputs.json · read-code.data.callGraph",
    payload: {
      totalNodes: readCodeData.callGraph?.nodes?.length ?? 0,
      totalEdges: readCodeData.callGraph?.edges?.length ?? 0,
      nodes: (readCodeData.callGraph?.nodes || []).slice(0, 3),
      edges: (readCodeData.callGraph?.edges || []).slice(0, 3),
      provenance: readCodeData.callGraph?.provenance,
    },
  },
  metadata: {
    source: "captured-cli-outputs.json · parse.provenance + export-rag.diagnostics",
    payload: {
      provenance: parseData.document?.provenance,
      exportRagDiagnostics: ragData.diagnostics,
      degraded: ragData.degraded ?? null,
    },
  },
};
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.writeFileSync(IR_OUT, JSON.stringify(irOutputs, null, 2) + "\n", "utf8");

// 8. Derive command/exit-code counts from real `describe` output
const describeJson = safeJsonParse(capturedOutputs.describe?.jsonText);
const describeCommands = describeJson?.data?.commands || [];
const describeExitCodes = describeJson?.data?.exitCodes || [];
const cliCommandCount = describeCommands.length || Object.keys(capturedOutputs).length;
const implementedCommandCount = describeCommands.filter((c) => c.status === "implemented").length || cliCommandCount;
const exitCodeCount = describeExitCodes.length || 10;
const exitCodeMax = exitCodeCount - 1;

// 8b. Build dedicated per-command README entries (command-docs.json) from real describe --json
const ZH_COMMAND_SUMMARY = {
  parse: "解析 OpenAPI、PDF、Office、Markdown、HTML、ZIP 与远程 URL，输出结构化 DocumentIR、Markdown 或 ApiSpecIR。",
  "read-code": "通过 AST 与调用图融合分析 TypeScript / JavaScript / Python / Go 仓库，提取接口路由、Schema 与调用链。",
  "export-rag": "离线切分接口规范与技术文档，导出 ChromaDB 与 JSONL 格式的 RAG 语料包。",
  ingest: "幂等索引接口规范与文档至域隔离的本地 SQLite + FTS5 知识库。",
  "kb sync": "基于内容哈希与游标将单域知识库增量同步至目标目录。",
  "kb query": "执行加权 RRF、规划检索或内存 BM25 检索，返回强制附带出处引用的结果。",
  "kb recall-test": "基于 QA JSONL 数据集执行只读召回评测（HitRate、MRR、NDCG@10）与归因分析。",
  "kb serve-dify": "在 127.0.0.1 环回地址启动兼容 Dify External Knowledge Base 的 POST /retrieval 服务。",
  package: "离线封装 SKILL.md、mcp-server.json 及 Claude Code / VS Code / Cursor / Codex / Dify / GitHub 配置。",
  preview: "构建单文件、零 CDN 依赖的离线交互文档 preview.html（Scalar UI + SVG 调用链与漂移视图）。",
  lint: "使用 @redocly/cli 或内置离线规则校验 OpenAPI 规范。",
  "gen-mock": "生成确定性 200 / 4xx / 5xx Mock 响应包与本地模拟服务。",
  "gen-eval": "基于接口规范自动生成 Python pytest 契约测试套件与烟雾测试脚手架。",
  mcp: "启动内置 13 工具 MCP SDK v2 服务端（支持 stdio / http / sse 传输）。",
  describe: "输出全部已注册 CLI 命令、参数 Schema、退出码与内置 MCP 工具的 JSON 清单。",
  doctor: "诊断 Node.js 运行时、可选本地 Worker、外部工具链与环境变量就绪状态。",
  "exit-codes": "列出标准 CLI 退出码（0–9）、错误码别名、可重试性与风险等级。",
  publish: "预留占位命令（Optional Wave O1/O2）。未传 --dry-run 时返回退出码 9（NOT_IMPLEMENTED）。",
};

const commandDocs = {};
for (const cmd of describeCommands) {
  const cap = capturedOutputs[cmd.name] || {};
  commandDocs[cmd.name] = {
    name: cmd.name,
    status: cmd.status || "implemented",
    mutatingOrIo: Boolean(cmd.mutatingOrIo),
    wave: cmd.wave || null,
    summaryEn: cmd.description,
    summaryZh: ZH_COMMAND_SUMMARY[cmd.name] || cmd.description,
    exampleArgs: cap.args || "",
    exitCode: typeof cap.exitCode === "number" ? cap.exitCode : 0,
    globalFlags: ["--json", "--ndjson", "--format text|json|ndjson", "--dry-run", "--workdir <dir>"],
    flags: (cmd.flags || []).map((f) => ({
      name: f.name,
      type: f.type,
      required: Boolean(f.required),
      default: f.default !== undefined ? f.default : null,
      enum: f.enum || null,
      description: f.description,
    })),
  };
}
fs.writeFileSync(COMMAND_DOCS_OUT, JSON.stringify(commandDocs, null, 2) + "\n", "utf8");

// 9. Build canonical site-truth.json
const siteTruth = {
  version,
  license,
  releaseTag: `v${version}`,
  nodeEngine: nodeEngineRaw,
  nodeMinShort,
  capturedFromRealBin,
  sources: {
    packageJson: "package.json",
    docParserRegistry: "src/ingestion/doc-parser/registry.ts",
    mcpToolRegistry: "src/mcp/tool-registry.ts",
    packageCmd: "src/cli/commands/package-cmd.ts",
    readCodeCmd: "src/cli/commands/read-code-cmd.ts",
  },
  counts: {
    cliCommands: cliCommandCount,
    implementedCommands: implementedCommandCount,
    mcpTools: mcpTools.length,
    fileExtensions: allExtensions.length,
    codeLanguages: codeLanguages.length,
    tier1Clients: tier1Clients.length,
    exitCodes: exitCodeCount,
    exitCodeMax,
  },
  mcpTools,
  tier1Clients,
  inputGroups: [
    {
      id: "api",
      titleKey: "inputs.r1.title",
      subKey: "inputs.r1.sub",
      tokens: ["OpenAPI 3.x", "Swagger 2.0", ...pickExts(EXT_GROUPS.api)],
      output: "→ ApiSpecIR",
    },
    {
      id: "pdf",
      titleKey: "inputs.r2.title",
      subKey: "inputs.r2.sub",
      tokens: [...pickExts(EXT_GROUPS.pdf), "Scanned PDF (PaddleOCR)", "Tables & Layout"],
      output: "→ DocumentIR",
    },
    {
      id: "office",
      titleKey: "inputs.r3.title",
      subKey: "inputs.r3.sub",
      tokens: pickExts(EXT_GROUPS.office),
      output: "→ DocumentIR",
    },
    {
      id: "markup",
      titleKey: "inputs.r4.title",
      subKey: "inputs.r4.sub",
      tokens: pickExts(EXT_GROUPS.markup),
      output: "→ DocumentIR / Markdown",
    },
    {
      id: "mediaArchive",
      titleKey: "inputs.r5.title",
      subKey: "inputs.r5.sub",
      tokens: [
        ...pickExts(EXT_GROUPS.archives),
        "HTTP(S) URLs",
        "YouTube",
        `Images (${pickExts(EXT_GROUPS.images).join("/")})`,
        `Audio (${pickExts(EXT_GROUPS.audio).join("/")})`,
      ],
      output: "→ DocumentIR / Metadata",
    },
    {
      id: "code",
      titleKey: "inputs.r6.title",
      subKey: "inputs.r6.sub",
      tokens: [...codeLanguages, "+ graph fallback"],
      output: "→ ApiSpecIR + CallGraphIR",
    },
  ],
};

fs.writeFileSync(TRUTH_OUT, JSON.stringify(siteTruth, null, 2) + "\n", "utf8");

// 10. Sync static HTML version/metadata anchors in index.html & playground.html
function syncHtmlFile(relFile) {
  const fullPath = path.join(WEBSITE_ROOT, relFile);
  if (!fs.existsSync(fullPath)) return;
  let html = fs.readFileSync(fullPath, "utf8");
  html = html.replace(/"softwareVersion":\s*"[^"]+"/, `"softwareVersion": "${version}"`);
  html = html.replace(/"license":\s*"[^"]+"/, `"license": "https://opensource.org/licenses/${license}"`);
  html = html.replace(/"softwareRequirements":\s*"Node\.js >= [^"]+"/, `"softwareRequirements": "Node.js >= ${nodeMinShort}"`);
  html = html.replace(
    /content="Spec2Agent local compiler for API intelligence:[^"]*"/,
    `content="Spec2Agent local compiler for API intelligence: ${cliCommandCount} CLI commands, ${mcpTools.length} MCP v2 tools, ${allExtensions.length} file extensions plus ${codeLanguages.length} backend languages, zero cloud dependencies"`
  );
  html = html.replace(/(data-repo-version[^>]*>)v[^<]+(<\/span>)/g, `$1v${version}$2`);
  fs.writeFileSync(fullPath, html, "utf8");
}

syncHtmlFile("index.html");
syncHtmlFile("playground.html");


// 11. Auto-generate website/public/llms.txt from repository truth
const llmsTxt = `# spec2agent

> Local-first CLI compiler for API intelligence. Turn OpenAPI specs, technical documents, and multi-language source code into a searchable SQLite FTS5 knowledge base, zero-CDN offline interactive docs, mocks, pytest suites, and MCP v2 / SKILL.md agent tools — with zero cloud dependency and zero Docker.

- Repository: https://github.com/my-viggo-pod/spec2agent
- Roadmap: https://github.com/my-viggo-pod/spec2agent/blob/main/ROADMAP.md
- Releases: https://github.com/my-viggo-pod/spec2agent/releases
- Interactive CLI Playground: https://my-viggo-pod.github.io/spec2agent/playground.html
- Version: v${version}
- License: ${license}
- Runtime: Node.js >= ${nodeMinShort} (native SQLite + FTS5) · Distributed as an npm package

## Quick Start

\`\`\`bash
npm install -g https://github.com/my-viggo-pod/spec2agent/releases/download/v${version}/spec2agent-${version}.tgz
\`\`\`

## Core Capabilities (${cliCommandCount} CLI Commands · ${implementedCommandCount} Implemented)

- \`parse\`: Parse ${allExtensions.length} registered file extensions (OpenAPI, Swagger, PDF, Office/OpenDocument, Markdown, HTML, XML, CSV, Jupyter, ZIP, images/audio metadata) and URLs into DocumentIR / Markdown / ApiSpecIR.
- \`read-code\`: Extract routes, schemas, call graphs, and mindmaps from ${codeLanguages.join(", ")} repositories.
- \`ingest\`, \`kb query\`, \`kb sync\`, \`export-rag\`, \`kb serve-dify\`: Domain-isolated local SQLite + FTS5 knowledge base with hybrid search, mandatory citations, incremental sync, ChromaDB/JSONL export, and Dify External Knowledge API.
- \`package\`, \`mcp\`: Compile OpenAPI into Anthropic \`SKILL.md\`, \`mcp-server.json\`, and configs for ${tier1Clients.join(", ")}, or run Spec2Agent's built-in ${mcpTools.length}-tool MCP v2 server (\`stdio\` / \`http\` / \`sse\`).
- \`preview\`: Generate a single zero-CDN offline \`preview.html\` (Scalar UI + SVG call-graph and doc-vs-code drift view).
- \`lint\`, \`gen-mock\`, \`gen-eval\`, \`kb recall-test\`, \`doctor\`: Offline OpenAPI validation, deterministic 200/4xx/5xx mock servers, pytest contract suites, and knowledge base recall benchmarking.
`;
fs.writeFileSync(path.join(WEBSITE_ROOT, "public", "llms.txt"), llmsTxt, "utf8");

console.log(
  `[sync-repo-truth] v${version} | Node ${nodeEngineRaw} | CLI=${cliCommandCount} (impl=${implementedCommandCount}) | MCP=${mcpTools.length} | Exts=${allExtensions.length} | Clients=${tier1Clients.length} | realBinCapture=${capturedFromRealBin}`
);
