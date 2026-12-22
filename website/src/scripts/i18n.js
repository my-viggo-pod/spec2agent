import SITE_TRUTH from "../data/site-truth.json";

export const I18N = {
  en: {
    "common.skip": "Skip to main content",
    "meta.titleIndex": "spec2agent — Local Compiler for API Intelligence, SQLite RAG & MCP Tools",
    "meta.titlePlayground": "CLI Playground — spec2agent Interactive Terminal & Live Docs",
    "pg.searchPlaceholder": "Filter commands...",
    "pg.manualPlaceholder": "e.g. lint, read-code, kb query",
    "pg.outputFormat": "Output Format",
    "pg.globalFlags": "Global Flags",
    "pg.defaultArgs": "Default Arguments",
    "pg.noRequiredFlags": "(no required flags)",
    "pg.openReadmeGh": "Open full README on GitHub ↗",
    "footer.releasesPill": "Releases",
    "footer.copyright": "© 2026 spec2agent · Open-Source Local-First Toolchain · Node.js >= {nodeMinShort}",
    "nav.overview": "Overview",
    "nav.playground": "Playground",
    "nav.docs": "Docs",
    "nav.releases": "Releases",
    "nav.download": "Download",
    "dl.header": "Install & Download",
    "dl.macTitle": "macOS (Apple Silicon & Intel)",
    "dl.macSub": "Copy shell install command",
    "dl.linuxTitle": "Linux (x64 & arm64)",
    "dl.linuxSub": "Copy bash install command",
    "dl.winTitle": "Windows (PowerShell 7+)",
    "dl.winSub": "Copy PowerShell install command",
    "dl.releases": "All Releases on GitHub ↗",
    "dl.playground": "Try in CLI Playground →",
    "hero.title": "The local compiler for API intelligence",
    "hero.subtitle": "Turn OpenAPI specs, technical docs, and source code into a searchable local knowledge base, offline interactive docs, mocks, and AI agent tools — zero cloud, zero Docker",
    "hero.ctaDownload": "Download Release",
    "hero.ctaDocs": "Read Documentation ↗",
    "hero.tryPlayground": "Open CLI Playground →",
    "common.copy": "Copy",
    "common.copied": "Copied",
    "common.run": "Run",
    "scene.cli": "Local CLI",
    "scene.cicd": "Lint &amp; Mock",
    "scene.harness": "Agent MCP",
    "scene.rag": "RAG Search",
    "caps.title": "Everything spec2agent can do, in one local toolchain",
    "caps.c1.title": "Multi-Format Document Parsing",
    "caps.c1.desc": "Parse OpenAPI, Swagger, PDF, Office (Word, Excel, PPT), Markdown, HTML, ZIP archives, and remote URLs into clean Markdown and structured Document IR",
    "caps.c2.title": "Codebase API Extraction",
    "caps.c2.desc": "Scan TypeScript, JavaScript, Python, and Go repositories with AST and call-graph fusion to extract routes, schemas, and mindmaps—even when docs are missing",
    "caps.c3.title": "Local Knowledge Base &amp; RAG",
    "caps.c3.desc": "Index specs into domain-isolated SQLite + FTS5 knowledge bases with hybrid search, mandatory citations, incremental sync, ChromaDB/JSONL export, and a Dify API",
    "caps.c4.title": "Agent Skills &amp; MCP Server",
    "caps.c4.desc": "Compile OpenAPI specs into SKILL.md, mcp-server.json, and client configs for Claude Code, VS Code, Cursor, Codex, Dify, and GitHub—or run Spec2Agent's built-in {mcpTools}-tool MCP server",
    "caps.c5.title": "Zero-CDN Offline Interactive Docs",
    "caps.c5.desc": "Build a single self-contained preview.html with Scalar UI, interactive SVG call graphs, and doc-vs-code drift views—ready to open locally or share offline",
    "caps.c6.title": "API Lint, Mocks &amp; Evaluation",
    "caps.c6.desc": "Validate OpenAPI specs offline, generate realistic 200/4xx/5xx mock servers, scaffold pytest contract suites, and benchmark knowledge base recall quality",
    "deploy.title": "Local-first by construction",
    "deploy.subtitle": "From an engineer's laptop to air-gapped networks, Spec2Agent keeps source code, specs, and SQLite indexes strictly inside your boundary",
    "trust.t1": "100% Local Data Residency",
    "trust.d1": "Built on Node 22 native SQLite + FTS5. Source code, documents, and indexes never leave your machine unless you explicitly configure a remote endpoint",
    "trust.t2": "Sandboxed &amp; Private by Default",
    "trust.d2": "File operations stay within your workspace directory; local HTTP/SSE servers bind to 127.0.0.1 with Bearer auth; external plugins stay off unless opted in",
    "trust.t3": "Scriptable &amp; Automation-Ready",
    "trust.d3": "Every command outputs clean human text, structured JSON, or streaming NDJSON with dry-run previews—easy to compose into shell scripts, IDEs, and CI workflows",
    "trust.t4": "Open Standards First",
    "trust.d4": "Zero proprietary lock-in: every output uses open formats including OpenAPI 3.0.3, JSON Schema, MCP v2 manifests, Markdown, and portable pytest suites",
    "inputs.title": "Supported input formats, in one list",
    "outputs.title": "Canonical IR outputs from real CLI runs",
    "outputs.cta": "Inspect full JSON in Playground",
    "outputs.t1.desc": "Normalized OpenAPI 3.0.3 paths, schemas, and embedded provenance",
    "outputs.t2.desc": "Structured sections, extracted endpoints, and page/line references",
    "outputs.t3.desc": "Function/route AST nodes, HANDLES/CALLS edges, and source locations",
    "outputs.t4.desc": "SHA-256 content hashes, producer IDs, timestamps, and chunk diagnostics",
    "inputs.cta": "Try parse in Playground",
    "inputs.r1.title": "API Specifications",
    "inputs.r1.sub": "Native schema parser",
    "inputs.r2.title": "PDF &amp; Scanned Docs",
    "inputs.r2.sub": "pdf-inspector + local OCR",
    "inputs.r3.title": "Office &amp; E-Books",
    "inputs.r3.sub": "Offline @firecrawl/anydoc",
    "inputs.r4.title": "Markup, Data &amp; Notebooks",
    "inputs.r4.sub": "Zero-dependency native parsers",
    "inputs.r5.title": "Archives, URLs &amp; Media",
    "inputs.r5.sub": "SSRF-guarded &amp; depth-limited",
    "inputs.r6.title": "Backend Source Code",
    "inputs.r6.sub": "AST + Call-Graph Fusion",
    "faq.title": "Developer FAQ",
    "faq.q1": "No OpenAPI spec — can it extract endpoints directly from backend source code?",
    "faq.a1": "Yes. Run <code class=\"font-mono-code text-[var(--accent-tint)]\">spec2agent read-code</code> on TypeScript, JavaScript, Python, or Go repos. It parses ASTs and call graphs (with optional <code class=\"font-mono-code text-[var(--accent-tint)]\">codebase-memory-mcp</code> fallback) to emit OpenAPI 3.0.3 ApiSpecIR, api.md, CallGraphIR, and mindmap.json",
    "faq.q2": "Why SQLite + FTS5 instead of an external vector database?",
    "faq.a2": "Node.js 22+ ships <code class=\"font-mono-code text-[var(--accent-tint)]\">node:sqlite</code> and FTS5 natively, eliminating Docker and cloud embedding keys. Hybrid weighted RRF retrieval attaches mandatory source citations to every hit. You can still configure <code class=\"font-mono-code text-[var(--accent-tint)]\">SPEC2AGENT_EMBEDDING_URL</code> or opt into <code class=\"font-mono-code text-[var(--accent-tint)]\">WeKnora-lite</code>",
    "faq.q3": "How does doc-vs-code drift detection work?",
    "faq.a3": "Pass <code class=\"font-mono-code text-[var(--accent-tint)]\">--doc-spec</code> to read-code or <code class=\"font-mono-code text-[var(--accent-tint)]\">--code-spec</code> to preview. Both sources normalize into canonical IR so route, method, and schema mismatches are surfaced as structured drift badges inside the offline <code class=\"font-mono-code text-[var(--accent-tint)]\">preview.html</code>",
    "faq.q4": "What's the difference between spec-only and external-ts modes in package?",
    "faq.a4": "The default builtin mode emits <code class=\"font-mono-code text-[var(--accent-tint)]\">spec-only</code> manifests (<code class=\"font-mono-code text-[var(--accent-tint)]\">SKILL.md</code>, <code class=\"font-mono-code text-[var(--accent-tint)]\">mcp-server.json</code>, Codex TOML, and Tier-1 client configs) without wrongly pointing them at Spec2Agent's Self-MCP. Switch to <code class=\"font-mono-code text-[var(--accent-tint)]\">openapi-mcp-generator</code> (<code class=\"font-mono-code text-[var(--accent-tint)]\">external-ts</code>) for a runnable TS MCP server",
    "faq.q5": "How do I wire Spec2Agent into CI pipelines as a contract or recall gate?",
    "faq.a5": "All commands emit <code class=\"font-mono-code text-[var(--accent-tint)]\">--json</code> / <code class=\"font-mono-code text-[var(--accent-tint)]\">--ndjson</code> envelopes with deterministic exit codes 0–{exitCodeMax} and <code class=\"font-mono-code text-[var(--accent-tint)]\">--dry-run</code>. Chain <code class=\"font-mono-code text-[var(--accent-tint)]\">lint --strict</code>, <code class=\"font-mono-code text-[var(--accent-tint)]\">gen-eval --run-smoke --gate-mode smoke</code>, and <code class=\"font-mono-code text-[var(--accent-tint)]\">kb recall-test</code> (HitRate / MRR / NDCG@10) so regressions fail CI deterministically",
    "faq.q6": "How are local security and SSRF boundaries enforced?",
    "faq.a6": "File I/O is sandboxed inside <code class=\"font-mono-code text-[var(--accent-tint)]\">--workdir</code> with symlink-escape blocking. Local HTTP/SSE servers bind strictly to <code class=\"font-mono-code text-[var(--accent-tint)]\">127.0.0.1</code> and require Bearer auth (exit 8 if missing). Remote URL fetching blocks loopback/metadata IPs by default, and external plugins remain opt-in",
    "cta.title": "Build your local API intelligence layer",
    "cta.subtitle": "Download the latest release from GitHub, try all {cliCommands} commands interactively in the CLI Playground, or browse the source repository",
    "cta.download": "Download on GitHub Releases",
    "cta.playground": "Open CLI Playground →",
    "pg.title": "Explore all {cliCommands} spec2agent commands",
    "pg.subtitle": "Toggle text / json / ndjson formats and flags in the interactive terminal, or read live GitHub documentation side by side",
    "pg.platform": "Platform",
    "pg.cmdTitle": "Executable Commands &amp; Flags",
    "pg.listTitle": "Commands",
    "pg.flagsTitle": "Command Flags",
    "pg.docsTitle": "Repo Docs",
    "pg.docsMatched": "Matched",
    "pg.docsFull": "Full README",
    "footer.tagline": "Local-first API intelligence and knowledge toolchain. Turn specs and source code into agent-ready tools with zero cloud dependency",
    "footer.colProduct": "Product",
    "footer.colDev": "Developers",
    "footer.colOss": "Open Source",
    "footer.overview": "Overview",
    "footer.capabilities": "Core Capabilities",
    "footer.faq": "FAQ",
    "footer.playground": "CLI Playground",
    "footer.docs": "Documentation ↗",
    "footer.download": "Download Releases ↗",
    "footer.quickstart": "Quick Start &amp; README ↗",
    "footer.mcpTools": "MCP v2 Tools ({mcpTools}) ↗",
    "footer.cliRef": "Interactive CLI Playground",
    "footer.repo": "Repository ↗",
    "footer.issues": "Issues ↗",
    "footer.prs": "Pull Requests ↗",
    "footer.changelog": "Releases ↗"
  },
  zh: {
    "common.skip": "跳转到主内容",
    "meta.titleIndex": "spec2agent — 面向 API 智能的本地编译器、SQLite RAG 与 MCP 工具链",
    "meta.titlePlayground": "CLI 终端 — spec2agent 交互式终端与实时仓库文档",
    "pg.searchPlaceholder": "搜索命令或关键词...",
    "pg.manualPlaceholder": "例如：lint、read-code、kb query",
    "pg.outputFormat": "输出格式",
    "pg.globalFlags": "全局参数",
    "pg.defaultArgs": "默认参数",
    "pg.noRequiredFlags": "（无需必填参数）",
    "pg.openReadmeGh": "在 GitHub 查看完整中文文档 ↗",
    "footer.releasesPill": "版本发布",
    "footer.copyright": "© 2026 spec2agent · 开源本地优先工具链 · Node.js >= {nodeMinShort}",
    "nav.overview": "首页",
    "nav.playground": "CLI 终端",
    "nav.docs": "文档",
    "nav.releases": "版本发布",
    "nav.download": "下载",
    "dl.header": "下载与安装",
    "dl.macTitle": "macOS（Apple Silicon / Intel）",
    "dl.macSub": "复制终端安装命令",
    "dl.linuxTitle": "Linux（x64 / arm64）",
    "dl.linuxSub": "复制 bash 安装命令",
    "dl.winTitle": "Windows（PowerShell 7+）",
    "dl.winSub": "复制 PowerShell 安装命令",
    "dl.releases": "查看 GitHub 全部版本 ↗",
    "dl.playground": "在线体验 CLI 终端 →",
    "hero.title": "面向 API 智能的本地编译器",
    "hero.subtitle": "将 OpenAPI 规范、技术文档与源码仓库本地转化为可检索知识库、离线交互文档、Mock 服务与 AI Agent 工具 —— 零云端依赖，零 Docker",
    "hero.ctaDownload": "下载 Releases",
    "hero.ctaDocs": "查看完整文档 ↗",
    "hero.tryPlayground": "打开 CLI 终端 →",
    "common.copy": "复制",
    "common.copied": "已复制",
    "common.run": "运行",
    "scene.cli": "本地 CLI",
    "scene.cicd": "校验与 Mock",
    "scene.harness": "Agent MCP",
    "scene.rag": "RAG 检索",
    "caps.title": "一套本地工具链，覆盖 API 智能全流程",
    "caps.c1.title": "多格式文档与规范解析",
    "caps.c1.desc": "将 OpenAPI、Swagger、PDF、Office（Word/Excel/PPT）、Markdown、HTML、ZIP 与远程网页统一解析为清晰的 Markdown 与结构化文档中间层",
    "caps.c2.title": "代码仓库接口与调用链提取",
    "caps.c2.desc": "通过 AST 与调用图融合分析 TypeScript、JavaScript、Python 与 Go 仓库，即使缺少文档也能自动提取路由、Schema 与接口导图",
    "caps.c3.title": "本地可溯源知识库与 RAG",
    "caps.c3.desc": "基于 SQLite + FTS5 构建按域隔离的本地知识库，支持混合检索、强制引用出处、增量同步、ChromaDB/JSONL 导出与 Dify 检索接口",
    "caps.c4.title": "Agent Skill 与 MCP 工具服务",
    "caps.c4.desc": "将任意 OpenAPI 规范打包为 SKILL.md 及 Claude Code、VS Code、Cursor、Codex、Dify、GitHub 配置，或一键启动内置 {mcpTools} 工具 MCP 服务",
    "caps.c5.title": "零外网离线交互文档",
    "caps.c5.desc": "生成单文件、零 CDN 依赖的交互式 preview.html，内置 Scalar 界面、交互式调用链视图与文档/代码差异对比，离线即可分享",
    "caps.c6.title": "规范校验、Mock 与契约评估",
    "caps.c6.desc": "离线校验 OpenAPI 规范，自动生成 200/4xx/5xx 语义 Mock 与本地模拟服务，产出 pytest 契约用例并评估知识库召回质量",
    "deploy.title": "从架构底层坚持本地优先",
    "deploy.subtitle": "无论是个人开发机还是私有内网环境，Spec2Agent 始终将源码、接口规范与 SQLite 索引严格留在你的边界之内",
    "trust.t1": "100% 本地数据驻留",
    "trust.d1": "基于 Node 22 原生 SQLite + FTS5 构建。除非你显式配置外部端点，源码、文档与检索索引绝不离开本机",
    "trust.t2": "默认沙箱与隐私保护",
    "trust.d2": "文件读写严格限定在工作目录内；本地 HTTP/SSE 服务默认绑定 127.0.0.1 并启用 Bearer 鉴权；外部插件默认关闭",
    "trust.t3": "面向脚本与自动化流水线",
    "trust.d3": "所有命令均支持可读文本、结构化 JSON 与流式 NDJSON 输出，并提供 dry-run 预演，轻松融入脚本、IDE 与 CI 流程",
    "trust.t4": "全面拥抱开放标准",
    "trust.d4": "拒绝私有锁定：所有产物均遵循 OpenAPI 3.0.3、JSON Schema、MCP v2 协议、Markdown 与可移植 pytest 用例标准",
    "inputs.title": "支持解析的全部输入类型",
    "outputs.title": "基于真实 CLI 输出的规范化 IR 产物",
    "outputs.cta": "在 Playground 查看完整 JSON",
    "outputs.t1.desc": "标准化的 OpenAPI 3.0.3 路径、Schema 与内嵌溯源信息",
    "outputs.t2.desc": "结构化章节、提取的接口端点与页码/行号引用",
    "outputs.t3.desc": "函数/路由 AST 节点、HANDLES/CALLS 调用边与源码定位",
    "outputs.t4.desc": "SHA-256 内容哈希、生成器标识、时间戳与分块诊断",
    "inputs.cta": "在工作台体验 parse",
    "inputs.r1.title": "API 规范文件",
    "inputs.r1.sub": "原生 Schema 解析器",
    "inputs.r2.title": "PDF 与扫描件",
    "inputs.r2.sub": "pdf-inspector + 本地 OCR",
    "inputs.r3.title": "Office 与电子书",
    "inputs.r3.sub": "离线 @firecrawl/anydoc",
    "inputs.r4.title": "标记文档、表格与 Notebook",
    "inputs.r4.sub": "零依赖原生解析器",
    "inputs.r5.title": "归档包、网页与媒体元数据",
    "inputs.r5.sub": "SSRF 防护与深度限制",
    "inputs.r6.title": "后端源码仓库",
    "inputs.r6.sub": "AST 与调用图融合",
    "faq.title": "开发者常见问题",
    "faq.q1": "没有 OpenAPI 规范文件，能直接从后端源码提取接口吗？",
    "faq.a1": "可以。对 TypeScript / JavaScript / Python / Go 仓库运行 <code class=\"font-mono-code text-[var(--accent-tint)]\">spec2agent read-code</code>，会自动解析 AST 与调用图（其他语言支持 <code class=\"font-mono-code text-[var(--accent-tint)]\">codebase-memory-mcp</code> 图谱回退），输出 OpenAPI 3.0.3 ApiSpecIR、api.md、CallGraphIR 与 mindmap.json",
    "faq.q2": "为什么默认选 SQLite + FTS5，而不是外置向量数据库？",
    "faq.a2": "Node.js 22+ 原生内置 <code class=\"font-mono-code text-[var(--accent-tint)]\">node:sqlite</code> 与 FTS5，彻底省掉 Docker 和云端 Embedding Key；配合加权 RRF 混合检索强制附带源码级引用溯源。若需要向量检索，可配置本地环回 <code class=\"font-mono-code text-[var(--accent-tint)]\">SPEC2AGENT_EMBEDDING_URL</code> 或切换可选 <code class=\"font-mono-code text-[var(--accent-tint)]\">WeKnora-lite</code> 驱动",
    "faq.q3": "文档和代码不一致（漂移）时怎么自动发现？",
    "faq.a3": "在 read-code 时传入 <code class=\"font-mono-code text-[var(--accent-tint)]\">--doc-spec</code>，或在 preview 时传入 <code class=\"font-mono-code text-[var(--accent-tint)]\">--code-spec</code>。工具会把文档与代码统一规范化为 IR，自动比对路由、HTTP 方法与 Schema 字段差异，并在离线 <code class=\"font-mono-code text-[var(--accent-tint)]\">preview.html</code> 中直接标出漂移项",
    "faq.q4": "package 产出的 spec-only 和 external-ts 两种 MCP 模式有什么区别？",
    "faq.a4": "默认 builtin 模式输出 <code class=\"font-mono-code text-[var(--accent-tint)]\">spec-only</code> 清单（<code class=\"font-mono-code text-[var(--accent-tint)]\">SKILL.md</code>、<code class=\"font-mono-code text-[var(--accent-tint)]\">mcp-server.json</code>、Codex TOML 与 {tier1Clients} 大客户端配置），不会把目标 API 误指向 Spec2Agent 自身的 Self-MCP；如需直接运行目标 API 的 TypeScript MCP 服务端，切换至 <code class=\"font-mono-code text-[var(--accent-tint)]\">openapi-mcp-generator</code>（<code class=\"font-mono-code text-[var(--accent-tint)]\">external-ts</code>）模式即可",
    "faq.q5": "怎么把 Spec2Agent 接进 CI 流水线作为契约与召回率门禁？",
    "faq.a5": "所有子命令统一输出 <code class=\"font-mono-code text-[var(--accent-tint)]\">--json</code> / <code class=\"font-mono-code text-[var(--accent-tint)]\">--ndjson</code> 结构化信封、规范退出码 0–{exitCodeMax} 及 <code class=\"font-mono-code text-[var(--accent-tint)]\">--dry-run</code> 预演。串联 <code class=\"font-mono-code text-[var(--accent-tint)]\">lint --strict</code>、<code class=\"font-mono-code text-[var(--accent-tint)]\">gen-eval --run-smoke --gate-mode smoke</code> 与 <code class=\"font-mono-code text-[var(--accent-tint)]\">kb recall-test</code>（HitRate / MRR / NDCG@10），即可实现确定性的 CI 回归拦截",
    "faq.q6": "本地文件读写、远程抓取与 MCP 服务的安全边界如何保证？",
    "faq.a6": "文件 IO 严格沙箱限定在 <code class=\"font-mono-code text-[var(--accent-tint)]\">--workdir</code> 内并拦截符号链接逃逸；本地 HTTP/SSE 服务强制绑定 <code class=\"font-mono-code text-[var(--accent-tint)]\">127.0.0.1</code> 并校验 Bearer Token（缺失以退出码 8 拒绝启动）；远程 URL 抓取默认拦截环回与元数据 IP（防 SSRF），外部插件默认关闭",
    "cta.title": "构建属于你的本地 API 智能层",
    "cta.subtitle": "前往 GitHub Releases 下载最新版本，在 CLI 终端交互体验全部 {cliCommands} 条命令，或直接查阅源码仓库",
    "cta.download": "前往 GitHub Releases 下载",
    "cta.playground": "进入 CLI 终端 →",
    "pg.title": "在线体验全部 {cliCommands} 条 spec2agent 命令",
    "pg.subtitle": "在交互式终端中组合 text / json / ndjson 输出格式与参数，并在右侧实时同步查阅 GitHub 仓库文档",
    "pg.platform": "平台仿真",
    "pg.cmdTitle": "可执行命令与参数",
    "pg.listTitle": "功能与命令",
    "pg.flagsTitle": "指令参数",
    "pg.docsTitle": "仓库文档",
    "pg.docsMatched": "当前命令",
    "pg.docsFull": "完整 README",
    "footer.tagline": "本地优先的 API 智能解析与知识库工具链：零云端依赖，将文档与源码转化为 AI 可调用的资产与工具",
    "footer.colProduct": "产品",
    "footer.capabilities": "核心能力",
    "footer.faq": "开发者 FAQ",
    "footer.prs": "Pull Requests ↗",
    "footer.colDev": "开发者",
    "footer.colOss": "开源项目",
    "footer.overview": "产品首页",
    "footer.playground": "CLI 终端",
    "footer.docs": "完整文档 ↗",
    "footer.download": "下载 Releases ↗",
    "footer.quickstart": "快速上手与 README ↗",
    "footer.mcpTools": "MCP v2 工具 ({mcpTools}) ↗",
    "footer.cliRef": "交互式 CLI 终端",
    "footer.repo": "代码仓库 ↗",
    "footer.issues": "问题反馈 ↗",
    "footer.changelog": "版本发布 ↗"
  }
};

let currentLang = "en";
const listeners = new Set();

export function getLang() {
  return currentLang;
}

export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function detectInitialLang() {
  try {
    const params = new URLSearchParams(window.location.search);
    const qLang = params.get("lang");
    if (qLang === "zh" || qLang === "en") return qLang;
    const saved = localStorage.getItem("spec2agent_lang");
    if (saved === "zh" || saved === "en") return saved;
    if (navigator.language && navigator.language.toLowerCase().startsWith("zh")) {
      return "zh";
    }
  } catch {}
  return "en";
}

function interpolateTruth(text) {
  if (typeof text !== "string" || !text.includes("{")) return text;
  const c = SITE_TRUTH.counts || {};
  return text
    .replaceAll("{version}", String(SITE_TRUTH.version || "0.1.0"))
    .replaceAll("{nodeMinShort}", String(SITE_TRUTH.nodeMinShort || "22.13"))
    .replaceAll("{cliCommands}", String(c.cliCommands ?? 18))
    .replaceAll("{implementedCommands}", String(c.implementedCommands ?? 17))
    .replaceAll("{mcpTools}", String(c.mcpTools ?? 13))
    .replaceAll("{fileExtensions}", String(c.fileExtensions ?? 39))
    .replaceAll("{tier1Clients}", String(c.tier1Clients ?? 6))
    .replaceAll("{exitCodeMax}", String(c.exitCodeMax ?? 9));
}

export function applyLanguage(lang, { syncUrl = false } = {}) {
  currentLang = lang === "zh" ? "zh" : "en";
  document.documentElement.lang = currentLang === "zh" ? "zh-CN" : "en";
  document.body.setAttribute("data-lang", currentLang);
  try {
    localStorage.setItem("spec2agent_lang", currentLang);
  } catch {}

  if (syncUrl && window.history && window.location.protocol !== "file:") {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("lang", currentLang);
      window.history.replaceState({}, "", url.toString());
    } catch {}
  }

  const dict = I18N[currentLang];
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    if (dict[key]) el.innerHTML = interpolateTruth(dict[key]);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    const key = el.getAttribute("data-i18n-placeholder");
    if (dict[key]) el.setAttribute("placeholder", interpolateTruth(dict[key]));
  });
  document.querySelectorAll("[data-i18n-aria-label]").forEach((el) => {
    const key = el.getAttribute("data-i18n-aria-label");
    if (dict[key]) el.setAttribute("aria-label", interpolateTruth(dict[key]));
  });
  const isPgOnly = Boolean(document.getElementById("view-playground")) && !document.getElementById("view-index");
  if (dict[isPgOnly ? "meta.titlePlayground" : "meta.titleIndex"]) {
    document.title = dict[isPgOnly ? "meta.titlePlayground" : "meta.titleIndex"];
  }

  // Keep deep-link hrefs and internal page links aligned with active language
  document.querySelectorAll("a[data-cmd-deeplink]").forEach((a) => {
    const cmd = a.getAttribute("data-cmd-deeplink");
    a.setAttribute("href", `./playground.html?cmd=${encodeURIComponent(cmd)}&lang=${currentLang}`);
  });
  document.querySelectorAll("a[data-internal-page]").forEach((a) => {
    const target = a.getAttribute("data-internal-page");
    if (target) a.setAttribute("href", `${target}?lang=${currentLang}`);
  });
  const GH_DOCS = currentLang === "zh"
    ? {
        readme: "https://github.com/my-viggo-pod/spec2agent/blob/master/README.zh-CN.md",
        quickstart: "https://github.com/my-viggo-pod/spec2agent/blob/master/README.zh-CN.md#%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B",
        mcp: "https://github.com/my-viggo-pod/spec2agent/blob/master/README.zh-CN.md#%E8%87%AA%E8%BA%AB-mcp-server"
      }
    : {
        readme: "https://github.com/my-viggo-pod/spec2agent/blob/master/README.md",
        quickstart: "https://github.com/my-viggo-pod/spec2agent/blob/master/README.md#quick-start",
        mcp: "https://github.com/my-viggo-pod/spec2agent/blob/master/README.md#mcp-server"
      };
  document.querySelectorAll("a[data-gh-doc]").forEach((a) => {
    const key = a.getAttribute("data-gh-doc");
    if (GH_DOCS[key]) a.setAttribute("href", GH_DOCS[key]);
  });

  const langLabel = document.getElementById("langCurrentLabel");
  if (langLabel) langLabel.textContent = currentLang === "en" ? "EN" : "中文";

  document.querySelectorAll("[data-lang-option]").forEach((opt) => {
    const on = opt.getAttribute("data-lang-option") === currentLang;
    opt.setAttribute("aria-checked", String(on));
    const check = opt.querySelector(".lang-check");
    if (check) check.classList.toggle("opacity-0", !on);
  });

  document.querySelectorAll(".lang-foot-btn").forEach((b) => {
    const on = b.getAttribute("data-set-lang") === currentLang;
    b.className = "lang-foot-btn " + (on ? "text-white font-medium" : "hover:text-white");
  });

  listeners.forEach((fn) => fn(currentLang));
}

const PLATFORM_INSTALL_CMDS = {
  macos: "git clone https://github.com/my-viggo-pod/spec2agent.git && cd spec2agent && npm ci && npm run build",
  linux: "git clone https://github.com/my-viggo-pod/spec2agent.git && cd spec2agent && npm ci && npm run build",
  windows: "git clone https://github.com/my-viggo-pod/spec2agent.git; cd spec2agent; npm ci; npm run build"
};

function initHeaderDropdowns() {
  const menus = [
    { btn: document.getElementById("langMenuBtn"), panel: document.getElementById("langMenuPanel") },
    { btn: document.getElementById("downloadMenuBtn"), panel: document.getElementById("downloadMenuPanel") }
  ].filter((m) => m.btn && m.panel);

  if (!menus.length) return;

  const closeAll = (exceptPanel = null) => {
    menus.forEach(({ btn, panel }) => {
      if (panel === exceptPanel) return;
      panel.hidden = true;
      btn.setAttribute("aria-expanded", "false");
    });
  };

  menus.forEach(({ btn, panel }) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = panel.hidden;
      closeAll(willOpen ? panel : null);
      panel.hidden = !willOpen;
      btn.setAttribute("aria-expanded", String(willOpen));
    });
    panel.addEventListener("click", (e) => e.stopPropagation());
  });

  document.addEventListener("click", () => closeAll());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const openMenu = menus.find(({ panel }) => !panel.hidden);
      closeAll();
      if (openMenu) openMenu.btn.focus();
    }
  });

  document.querySelectorAll("[data-lang-option]").forEach((opt) => {
    opt.addEventListener("click", () => {
      const target = opt.getAttribute("data-lang-option") || "en";
      applyLanguage(target, { syncUrl: true });
      closeAll();
    });
  });

  document.querySelectorAll("[data-copy-platform]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const plat = btn.getAttribute("data-copy-platform") || "linux";
      const cmd = PLATFORM_INSTALL_CMDS[plat] || PLATFORM_INSTALL_CMDS.linux;
      try {
        await navigator.clipboard.writeText(cmd);
      } catch {}
      const names = { macos: "macOS", linux: "Linux", windows: "Windows PowerShell" };
      const label = names[plat] || plat;
      showToast(currentLang === "zh" ? `已复制 ${label} 安装命令` : `Copied ${label} install command`);
      closeAll();
    });
  });
}

let i18nInitialized = false;

function initOverflowTooltips() {
  let tipEl = document.getElementById("overflowTooltipEl");
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.id = "overflowTooltipEl";
    tipEl.setAttribute("role", "tooltip");
    tipEl.className = "overflow-tooltip";
    tipEl.hidden = true;
    document.body.appendChild(tipEl);
  }

  let activeTarget = null;

  function isElementTruncated(el) {
    if (!el || el.nodeType !== 1) return false;
    const text = (el.getAttribute("data-tip") || el.textContent || "").trim();
    if (!text) return false;
    if (el.hasAttribute("data-tip")) return true;
    const style = window.getComputedStyle(el);
    const clipsX =
      style.textOverflow === "ellipsis" ||
      style.overflowX === "hidden" ||
      style.overflow === "hidden" ||
      el.classList.contains("truncate");
    const clipsY =
      (style.webkitLineClamp && style.webkitLineClamp !== "none") ||
      el.classList.contains("line-clamp-1") ||
      el.classList.contains("line-clamp-2") ||
      el.classList.contains("line-clamp-3");
    if (!clipsX && !clipsY && !el.hasAttribute("data-overflow-tip")) return false;
    return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
  }

  function findTruncatedTarget(start) {
    let cur = start && start.nodeType === 1 ? start : start && start.parentElement;
    for (let depth = 0; cur && depth < 4; depth++, cur = cur.parentElement) {
      if (cur === document.body || cur === document.documentElement) break;
      if (cur.classList && (cur.classList.contains("xterm") || cur.closest(".xterm"))) break;
      if (isElementTruncated(cur)) return cur;
    }
    return null;
  }

  function showTip(el) {
    const fullText = (el.getAttribute("data-tip") || el.textContent || "").replace(/\s+/g, " ").trim();
    if (!fullText) return;
    activeTarget = el;
    tipEl.textContent = fullText;
    tipEl.hidden = false;
    tipEl.classList.remove("is-visible");

    const rect = el.getBoundingClientRect();
    const tipRect = tipEl.getBoundingClientRect();
    const margin = 10;
    let left = rect.left + rect.width / 2 - tipRect.width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));
    let top = rect.top - tipRect.height - 8;
    if (top < margin) {
      top = rect.bottom + 8;
    }
    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
    requestAnimationFrame(() => {
      if (activeTarget === el) tipEl.classList.add("is-visible");
    });
  }

  function hideTip() {
    activeTarget = null;
    tipEl.classList.remove("is-visible");
    tipEl.hidden = true;
  }

  document.addEventListener("mouseover", (e) => {
    const match = findTruncatedTarget(e.target);
    if (match) {
      if (match !== activeTarget) showTip(match);
    } else if (activeTarget) {
      hideTip();
    }
  });

  document.addEventListener("mouseout", (e) => {
    if (!activeTarget) return;
    const rel = e.relatedTarget;
    if (!rel || !activeTarget.contains(rel)) {
      const next = findTruncatedTarget(rel);
      if (next) showTip(next);
      else hideTip();
    }
  });

  document.addEventListener("focusin", (e) => {
    const match = findTruncatedTarget(e.target);
    if (match) showTip(match);
  });

  document.addEventListener("focusout", () => hideTip());
  window.addEventListener("scroll", () => hideTip(), true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideTip();
  });
}

export function initI18n() {
  if (i18nInitialized) return;
  i18nInitialized = true;
  const initial = detectInitialLang();
  applyLanguage(initial, { syncUrl: false });
  initHeaderDropdowns();
  initOverflowTooltips();

  document.querySelectorAll(".lang-foot-btn").forEach((b) => {
    b.addEventListener("click", () => {
      applyLanguage(b.getAttribute("data-set-lang") || "en", { syncUrl: true });
    });
  });
}

let toastTimer = null;
export function showToast(msg) {
  const el = document.getElementById("toastEl");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("opacity-0", "translate-y-2", "pointer-events-none");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add("opacity-0", "translate-y-2", "pointer-events-none");
  }, 2200);
}
