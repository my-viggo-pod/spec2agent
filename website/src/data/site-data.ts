export type Lang = "en" | "zh";
export type OsKind = "linux" | "macos" | "windows";
export type StageKey = "ingest" | "rag" | "verify" | "agent";

export const REPO_URL = "https://github.com/my-viggo-pod/spec2agent";
export const RELEASES_URL = `${REPO_URL}/releases`;
export const README_EN_URL = `${REPO_URL}/blob/master/README.md`;
export const README_ZH_URL = `${REPO_URL}/blob/master/README.zh-CN.md`;
export const INSTALL_CMD =
  "git clone https://github.com/my-viggo-pod/spec2agent.git && cd spec2agent && npm ci && npm run build";

export const PLATFORM_COMMANDS: Record<OsKind, string> = {
  macos: INSTALL_CMD,
  linux: INSTALL_CMD,
  windows:
    "git clone https://github.com/my-viggo-pod/spec2agent.git; cd spec2agent; npm ci; npm run build",
};

export interface PipelineStage {
  key: StageKey;
  index: string;
  label: Record<Lang, string>;
  command: string;
  summary: Record<Lang, string>;
  inputLabel: string;
  irBadge: string;
  outputTitle: string;
  outputCode: string;
  metrics: Record<Lang, string[]>;
  sceneKey: "cli" | "cicd" | "harness" | "rag";
}

export const PIPELINE_STAGES: PipelineStage[] = [
  {
    key: "ingest",
    index: "01",
    label: { en: "Doc + Code Fusion", zh: "文档与代码融合" },
    command: "spec2agent read-code --entry ./src/routes --doc-spec ./openapi.yaml --with-call-graph",
    summary: {
      en: "Parse 14+ doc formats offline and fuse TS/JS/Python/Go ASTs into canonical IR with automated doc-vs-code drift detection.",
      zh: "离线解析 14+ 文档格式并与 TS/JS/Python/Go AST 融合为规范中间层，自动检出文档与代码漂移。",
    },
    inputLabel: "PDF / Office / OpenAPI + AST",
    irBadge: "DocumentIR + ApiSpecIR + CallGraphIR",
    outputTitle: "ir/drift-report.json",
    outputCode: `{
  "specVersion": "3.0.3",
  "endpointsExtracted": 24,
  "docVsCodeDrift": [
    {
      "route": "POST /v1/refunds",
      "issue": "idempotency_key missing in PDF spec"
    }
  ],
  "provenanceHash": "sha256:9f4c...e21a"
}`,
    metrics: {
      en: ["14+ Offline Formats", "TS / JS / Python / Go AST", "Doc-vs-Code Drift"],
      zh: ["14+ 格式离线解析", "TS / JS / Python / Go AST", "文档代码漂移检测"],
    },
    sceneKey: "cli",
  },
  {
    key: "rag",
    index: "02",
    label: { en: "Zero-Docker Local RAG", zh: "零 Docker 本地 RAG" },
    command: 'spec2agent kb query --q "refund idempotency" --domain api --retrieval rrf',
    summary: {
      en: "Domain-isolated SQLite + FTS5 knowledge base running natively on Node 22 with weighted RRF and mandatory source citations.",
      zh: "基于 Node 22 原生 SQLite + FTS5 构建域隔离知识库，支持加权 RRF 与强制源码级引用溯源。",
    },
    inputLabel: "Canonical IR → SQLite FTS5",
    irBadge: "Weighted RRF · Mandatory Citations",
    outputTitle: "kb/query-result.json",
    outputCode: `{
  "domain": "api",
  "driver": "node:sqlite (FTS5)",
  "hits": [
    {
      "score": 0.942,
      "citation": "payments-openapi.yaml#L84-L102",
      "snippet": "Idempotency-Key header is required for safe retry."
    }
  ]
}`,
    metrics: {
      en: ["Native Node 22 SQLite", "HitRate / MRR / NDCG@10", "Dify External KB API"],
      zh: ["Node 22 原生 SQLite", "HitRate / MRR / NDCG@10", "兼容 Dify 检索接口"],
    },
    sceneKey: "rag",
  },
  {
    key: "verify",
    index: "03",
    label: { en: "Offline Docs & Contracts", zh: "离线文档与契约验证" },
    command: "spec2agent preview --input ./openapi.yaml --output ./out/preview --lang zh",
    summary: {
      en: "Compile a single zero-CDN preview.html (Scalar + interactive SVG tree), deterministic 200/4xx/5xx mocks, and pytest contract suites.",
      zh: "生成零 CDN 单文件 preview.html（Scalar + 交互式 SVG 树）、确定性 Mock 与 pytest 契约测试套件。",
    },
    inputLabel: "ApiSpecIR → Verification Suite",
    irBadge: "Scalar UI · SVG Tree · pytest",
    outputTitle: "out/verification-manifest.txt",
    outputCode: `✔ out/preview/preview.html       (Zero-CDN single HTML)
✔ out/mocks/refunds-200-4xx.json (Deterministic semantic mocks)
✔ out/eval/test_contracts.py     (pytest + schemathesis ready)
✔ lint status: 0 errors          (offline builtin engine)`,
    metrics: {
      en: ["Zero-CDN Air-Gapped HTML", "Semantic 200/4xx/5xx Mocks", "pytest Smoke Gate"],
      zh: ["零 CDN 离线分享", "200/4xx/5xx 语义 Mock", "pytest 契约门禁"],
    },
    sceneKey: "cicd",
  },
  {
    key: "agent",
    index: "04",
    label: { en: "Agent Skills & MCP v2", zh: "Agent Skill 与 MCP v2" },
    command: "spec2agent package --input ./openapi.yaml --clients claude,vscode,cursor,codex,dify,github",
    summary: {
      en: "Package OpenAPI specs into SKILL.md and 6 Tier-1 client manifests, or run the built-in 13-tool MCP v2 server with dynamic mode.",
      zh: "一键编译 SKILL.md 与 6 大 Tier-1 客户端清单，或启动内置 13 工具 MCP v2 服务（支持动态模式省 Token）。",
    },
    inputLabel: "OpenAPI 3.0.3 → Agent Bundle",
    irBadge: "MCP SDK v2 · Dynamic Tool Mode",
    outputTitle: "out/assets/mcp-server.json",
    outputCode: `{
  "serverMode": "spec-only",
  "clients": ["claude", "vscode", "cursor", "codex", "dify", "github"],
  "selfMcp": {
    "command": "node",
    "args": ["./bin/spec2agent", "mcp", "--tool-mode", "dynamic"],
    "toolsExposed": 13
  }
}`,
    metrics: {
      en: ["13 Built-in MCP v2 Tools", "6 Tier-1 Client Manifests", "Dynamic Mode Saves Context"],
      zh: ["13 个内置 MCP v2 工具", "6 大 Tier-1 客户端清单", "Dynamic 模式节省上下文"],
    },
    sceneKey: "harness",
  },
];

export interface CapabilityCard {
  id: string;
  tag: string;
  title: Record<Lang, string>;
  highlight: Record<Lang, string>;
  desc: Record<Lang, string>;
  commands: string[];
  featured?: boolean;
}

export const CAPABILITY_CARDS: CapabilityCard[] = [
  {
    id: "rag",
    tag: "KNOWLEDGE",
    featured: true,
    title: { en: "Local Knowledge Base & RAG", zh: "本地可溯源知识库与 RAG" },
    highlight: {
      en: "SQLite + FTS5 · Hybrid RRF · Mandatory Citations",
      zh: "SQLite + FTS5 · 加权 RRF · 强制引用溯源",
    },
    desc: {
      en: "Index specs and docs into domain-isolated SQLite + FTS5 knowledge bases with weighted RRF retrieval, mandatory citations, incremental sync, ChromaDB/JSONL export, and a Dify-compatible API.",
      zh: "基于 SQLite + FTS5 构建按域隔离的本地知识库，支持加权 RRF 混合检索、强制引用出处、增量同步、ChromaDB/JSONL 导出与 Dify 检索接口。",
    },
    commands: ["ingest", "kb query", "kb sync", "export-rag", "kb serve-dify"],
  },
  {
    id: "parse",
    tag: "INGESTION",
    title: { en: "Multi-Format Document Parsing", zh: "多格式文档与规范解析" },
    highlight: { en: "14+ Formats · Offline OCR · DocumentIR", zh: "14+ 格式 · 离线 OCR · DocumentIR" },
    desc: {
      en: "Parse OpenAPI, Swagger, PDF, Office (Word, Excel, PPT), Markdown, HTML, XML, ZIP archives, and remote URLs into clean Markdown and structured DocumentIR.",
      zh: "将 OpenAPI、Swagger、PDF、Office（Word/Excel/PPT）、Markdown、HTML、XML、ZIP 与远程网页统一解析为结构化 DocumentIR。",
    },
    commands: ["parse"],
  },
  {
    id: "code",
    tag: "CODE INTEL",
    title: { en: "Codebase API Extraction", zh: "代码仓库接口与调用链提取" },
    highlight: { en: "TS · JS · Python · Go AST", zh: "TS · JS · Python · Go AST" },
    desc: {
      en: "Scan backend repositories with AST and call-graph fusion to extract routes, schemas, and mindmaps—even when documentation is missing or out of date.",
      zh: "通过 AST 与调用图融合分析 TypeScript、JavaScript、Python 与 Go 仓库，自动提取路由、Schema 与接口导图并标出漂移。",
    },
    commands: ["read-code"],
  },
  {
    id: "agent",
    tag: "AGENT TOOLS",
    featured: true,
    title: { en: "Agent Skills & MCP v2 Server", zh: "Agent Skill 与 MCP v2 工具服务" },
    highlight: {
      en: "13 Built-in MCP v2 Tools · SKILL.md · 6 Clients",
      zh: "13 个内置 MCP v2 工具 · SKILL.md · 6 大客户端",
    },
    desc: {
      en: "Compile OpenAPI specs into SKILL.md, spec-only or external-TS mcp-server.json, and ready-to-use configs for Claude Code, VS Code, Cursor, Codex (TOML), Dify, and GitHub—or run Spec2Agent's built-in 13-tool MCP server.",
      zh: "一键将 OpenAPI 规范打包为 SKILL.md、mcp-server.json 与 Claude Code、VS Code、Cursor、Codex（TOML）、Dify、GitHub 清单，或启动内置 13 工具 MCP 服务。",
    },
    commands: ["package", "mcp", "describe"],
  },
  {
    id: "preview",
    tag: "OFFLINE DOCS",
    featured: true,
    title: { en: "Zero-CDN Offline Interactive Docs", zh: "零外网离线交互文档" },
    highlight: {
      en: "Single preview.html · Scalar UI · Interactive SVG Tree",
      zh: "单文件 preview.html · Scalar UI · 交互式 SVG 树",
    },
    desc: {
      en: "Build a single self-contained preview.html with Scalar UI, interactive SVG call trees, and doc-vs-code drift badges—ready to open locally or share in air-gapped networks.",
      zh: "生成单文件、零 CDN 依赖的交互式 preview.html，内置 Scalar 界面、交互式 SVG 调用树与文档/代码漂移标记，离线即可分享。",
    },
    commands: ["preview"],
  },
  {
    id: "verify",
    tag: "VERIFICATION",
    title: { en: "Lint, Mocks, Evaluation & Doctor", zh: "规范校验、Mock 与契约评估" },
    highlight: { en: "Redocly / Builtin · pytest · Recall Bench", zh: "离线校验 · pytest · 召回评测" },
    desc: {
      en: "Validate OpenAPI specs offline, generate deterministic 200/4xx/5xx mocks, scaffold pytest contract suites, benchmark KB recall quality, and diagnose local workers.",
      zh: "离线校验 OpenAPI 规范，自动生成确定性 Mock 服务、pytest 契约用例，评估知识库召回质量，并一键诊断本地运行环境。",
    },
    commands: ["lint", "gen-mock", "gen-eval", "kb recall-test"],
  },
];

export const TRUST_PILLARS: Array<{
  num: string;
  title: Record<Lang, string>;
  highlight: Record<Lang, string>;
  desc: Record<Lang, string>;
}> = [
  {
    num: "01 · RESIDENCY",
    title: { en: "100% Local Data Residency", zh: "100% 本地数据驻留" },
    highlight: {
      en: "Zero Cloud · Zero Docker · Native Node 22 SQLite",
      zh: "零云端 · 零 Docker · Node 22 原生 SQLite",
    },
    desc: {
      en: "Built on Node 22 native SQLite + FTS5. Source code, specs, and retrieval indexes never leave your machine unless you explicitly opt into a remote endpoint.",
      zh: "基于 Node 22 原生 SQLite + FTS5 构建。除非你显式配置外部端点，源码、文档与检索索引绝不离开本机。",
    },
  },
  {
    num: "02 · SANDBOX",
    title: { en: "Sandboxed & Private by Default", zh: "默认沙箱与隐私保护" },
    highlight: { en: "--workdir Guard · 127.0.0.1 Bearer Auth", zh: "路径沙箱 · 127.0.0.1 Bearer 鉴权" },
    desc: {
      en: "File operations stay strictly within your workspace boundary; HTTP/SSE servers bind to loopback with Bearer auth; external plugins stay off by default.",
      zh: "文件读写严格限定在工作目录内；本地 HTTP/SSE 服务默认绑定 127.0.0.1 并启用 Bearer 鉴权；外部插件默认关闭。",
    },
  },
  {
    num: "03 · AUTOMATION",
    title: { en: "Scriptable & CI-Ready Contracts", zh: "面向脚本与自动化流水线" },
    highlight: { en: "text / --json / --ndjson · exit 0–9", zh: "text / --json / --ndjson · 退出码 0–9" },
    desc: {
      en: "Every command outputs deterministic human text, structured JSON envelopes, or streaming NDJSON with --dry-run previews for clean IDE and CI integration.",
      zh: "所有命令统一支持可读文本、结构化 JSON 与流式 NDJSON 输出，并提供 --dry-run 预演，轻松融入脚本、IDE 与 CI 门禁。",
    },
  },
  {
    num: "04 · STANDARDS",
    title: { en: "Open Standards, Zero Lock-In", zh: "全面拥抱开放标准" },
    highlight: {
      en: "OpenAPI 3.0.3 · JSON Schema · MCP v2 · pytest",
      zh: "OpenAPI 3.0.3 · JSON Schema · MCP v2 · pytest",
    },
    desc: {
      en: "Every compiled output uses portable open formats—OpenAPI 3.0.3, JSON Schema, MCP v2 manifests, Codex TOML, Markdown, and standard pytest suites.",
      zh: "所有产物均遵循开放标准：OpenAPI 3.0.3、JSON Schema、MCP v2 清单、Codex TOML、Markdown 与可移植 pytest 用例。",
    },
  },
];

export const FAQ_ITEMS: Array<{ q: Record<Lang, string>; a: Record<Lang, string> }> = [
  {
    q: {
      en: "Does Spec2Agent require Docker, a vector database, or cloud API keys?",
      zh: "Spec2Agent 是否需要 Docker、外置向量数据库或云端 API Key？",
    },
    a: {
      en: "No. Spec2Agent runs 100% locally on Node.js 22.13+ using native SQLite and FTS5 for full-text and hybrid RRF retrieval. No Docker containers, external vector databases, or cloud LLM keys are required.",
      zh: "不需要。Spec2Agent 基于 Node.js 22.13+ 内置的原生 SQLite 与 FTS5 纯本地运行，零 Docker 容器、零外置向量库、无需任何云端密钥即可开箱使用。",
    },
  },
  {
    q: {
      en: "Which document formats and programming languages are supported?",
      zh: "支持解析哪些文档格式和源码语言？",
    },
    a: {
      en: "You can parse OpenAPI 3.x, Swagger, PDF, Office files (Word, Excel, PowerPoint), Markdown, HTML, XML, ZIP archives, and remote URLs. For source code, read-code analyzes TypeScript, JavaScript, Python, and Go repositories.",
      zh: "文档侧支持 OpenAPI 3.x、Swagger、PDF、Office（Word/Excel/PowerPoint）、Markdown、HTML、XML、ZIP 归档与远程 URL；代码侧支持分析 TypeScript、JavaScript、Python 与 Go 仓库。",
    },
  },
  {
    q: {
      en: "Which AI coding assistants and agent frameworks work with Spec2Agent?",
      zh: "可以无缝接入哪些 AI 编程助手与 Agent 平台？",
    },
    a: {
      en: "The package command generates Anthropic/Enterprise SKILL.md, mcp-server.json, and ready-to-import configs for Claude Code, VS Code, Cursor, Codex (TOML), Dify, and GitHub. You can also attach Spec2Agent's built-in 13-tool MCP v2 server via stdio, HTTP, or SSE.",
      zh: "package 命令可一键生成 SKILL.md、mcp-server.json 以及 Claude Code、VS Code、Cursor、Codex（TOML）、Dify 与 GitHub 配置；也可通过 stdio / HTTP / SSE 直接挂载内置 13 工具 MCP v2 服务。",
    },
  },
  {
    q: {
      en: "Can I share generated API documentation in an air-gapped or offline environment?",
      zh: "生成的交互式 API 文档能否在离线或内网环境打开？",
    },
    a: {
      en: "Yes. The preview command compiles a single self-contained preview.html using Scalar UI with zero external CDN requests, including interactive SVG call trees and doc-vs-code drift badges.",
      zh: "完全可以。preview 命令产出单个零 CDN 依赖的离线 preview.html，内置 Scalar 界面、交互式 SVG 调用树与文档/代码漂移标记，拷贝给团队成员即可直接双击查看。",
    },
  },
];

export const MCP_TOOLS = [
  { name: "spec2agent_parse", cli: "parse", group: "Ingestion" },
  { name: "spec2agent_read_code", cli: "read-code", group: "Ingestion" },
  { name: "spec2agent_export_rag", cli: "export-rag", group: "RAG" },
  { name: "spec2agent_ingest", cli: "ingest", group: "RAG" },
  { name: "spec2agent_kb_query", cli: "kb query", group: "RAG" },
  { name: "spec2agent_kb_sync", cli: "kb sync", group: "RAG" },
  { name: "spec2agent_kb_recall_test", cli: "kb recall-test", group: "RAG" },
  { name: "spec2agent_gen_mock", cli: "gen-mock", group: "Verify" },
  { name: "spec2agent_gen_eval", cli: "gen-eval", group: "Verify" },
  { name: "spec2agent_preview", cli: "preview", group: "Verify" },
  { name: "spec2agent_lint", cli: "lint", group: "Verify" },
  { name: "spec2agent_package", cli: "package", group: "Agent" },
  { name: "spec2agent_doctor", cli: "doctor", group: "System" },
] as const;

export const CLIENT_PLATFORMS = [
  { name: "Claude Code", file: "claude-mcp.json" },
  { name: "VS Code", file: "vscode-mcp.json" },
  { name: "Cursor", file: "cursor-mcp.json" },
  { name: "Codex", file: "codex-mcp.toml" },
  { name: "Dify", file: "dify-tool-provider.json" },
  { name: "GitHub", file: "github-mcp.json" },
] as const;

export const CMD_DESCRIPTIONS: Record<string, Record<Lang, string>> = {
  parse: {
    en: "Parse multi-format documents, archives, or URLs into DocumentIR, Markdown, or OpenAPI.",
    zh: "解析多格式文档、压缩包或 URL 为 DocumentIR / Markdown / OpenAPI。",
  },
  "read-code": {
    en: "Extract ApiSpecIR, api.md, CallGraphIR, and mindmaps from TS/JS/Python/Go source code.",
    zh: "从 TS/JS/Python/Go 源码提取 ApiSpecIR、api.md、CallGraphIR 与接口导图。",
  },
  ingest: {
    en: "Idempotently index specs and docs into a domain-isolated SQLite FTS5 knowledge base.",
    zh: "幂等入库至域隔离本地 SQLite FTS5 知识库。",
  },
  "kb query": {
    en: "Run weighted RRF, planned retrieval, or BM25 search with mandatory citations.",
    zh: "执行加权 RRF、规划检索或内存 BM25 检索，强制附带引用出处。",
  },
  "kb sync": {
    en: "Incrementally sync domain knowledge base deltas by content hash.",
    zh: "按内容哈希增量同步单域知识库至目标目录。",
  },
  "kb recall-test": {
    en: "Evaluate recall quality (HitRate, MRR, NDCG@10) with cascade attribution.",
    zh: "基于 QA JSONL 执行召回评测（HitRate / MRR / NDCG@10）与归因。",
  },
  "kb serve-dify": {
    en: "Serve a Dify External Knowledge Base compatible POST /retrieval loopback endpoint.",
    zh: "启动兼容 Dify External Knowledge Base 的 POST /retrieval 本地环回服务。",
  },
  "export-rag": {
    en: "Chunk and export ChromaDB / JSONL RAG bundles offline.",
    zh: "离线切分并导出 ChromaDB / JSONL RAG 资产包。",
  },
  package: {
    en: "Compile OpenAPI specs into SKILL.md, mcp-server.json, and 6 Tier-1 client manifests.",
    zh: "离线封装 SKILL.md、mcp-server.json 与 6 大 Tier-1 客户端清单。",
  },
  preview: {
    en: "Generate a single self-contained zero-CDN preview.html (Scalar + interactive SVG tree).",
    zh: "生成自包含零 CDN 离线 preview.html（Scalar + 交互式 SVG 树）。",
  },
  lint: {
    en: "Validate OpenAPI specs via @redocly/cli or offline builtin rules.",
    zh: "通过 @redocly/cli 或离线内置引擎校验 OpenAPI 规范。",
  },
  "gen-mock": {
    en: "Generate deterministic 200/4xx/5xx mock suites and optional local mock server.",
    zh: "生成确定性 200/4xx/5xx Mock 数据并可选启动本地模拟服务。",
  },
  "gen-eval": {
    en: "Generate pytest contract suites and run smoke verification loops.",
    zh: "生成 Python pytest 契约测试套件并执行冒烟验证闭环。",
  },
  mcp: {
    en: "Start Spec2Agent's built-in 13-tool MCP SDK v2 server (stdio / HTTP / SSE).",
    zh: "启动内置 13 工具 MCP SDK v2 服务端（stdio / HTTP / SSE）。",
  },
  describe: {
    en: "Emit machine-readable JSON manifest of all commands, flags, and MCP tools.",
    zh: "输出所有命令、参数与 MCP 工具的机器可读 JSON 清单。",
  },
  "exit-codes": {
    en: "Print canonical exit codes (0–9) and retry semantics.",
    zh: "输出规范退出码（0–9）与可重试语义。",
  },
  publish: {
    en: "Reserved command returning NOT_IMPLEMENTED (use export-rag --target-plugin static-site).",
    zh: "保留占位命令（当前返回 NOT_IMPLEMENTED，请使用 export-rag --target-plugin static-site）。",
  },
};
