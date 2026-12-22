export const I18N = {
  en: {
    "common.skip": "Skip to main content",
    "meta.titleIndex": "api-forge — Local Compiler for API Intelligence, SQLite RAG & MCP Tools",
    "meta.titlePlayground": "CLI Playground — api-forge Interactive Terminal & Live Docs",
    "metrics.u2": "FORMATS",
    "metrics.u4": "CLOUD",
    "pg.searchPlaceholder": "Filter commands...",
    "pg.manualPlaceholder": "e.g. lint, read-code, kb query",
    "pg.outputFormat": "Output Format",
    "pg.globalFlags": "Global Flags",
    "pg.defaultArgs": "Default Arguments",
    "pg.noRequiredFlags": "(no required flags)",
    "pg.openReadmeGh": "Open full README on GitHub ↗",
    "footer.releasesPill": "Releases",
    "footer.copyright": "© 2026 api-forge · Open-Source Local-First Toolchain · Node.js >= 22.13",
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
    "hero.title": "The local compiler for API intelligence.",
    "hero.subtitle": "Turn OpenAPI specs, technical docs, and source code into a searchable local knowledge base, offline interactive docs, mocks, and AI agent tools — zero cloud, zero Docker.",
    "hero.ctaDownload": "Download Release",
    "hero.ctaDocs": "Read Documentation ↗",
    "hero.demoNote": "Interactive terminal preview · Runs natively on Linux, macOS &amp; Windows",
    "hero.tryPlayground": "Open CLI Playground →",
    "common.copy": "Copy",
    "common.copied": "Copied",
    "common.run": "Run",
    "scene.cli": "Local CLI",
    "scene.cicd": "Lint &amp; Mock",
    "scene.harness": "Agent MCP",
    "scene.rag": "RAG Search",
    "metrics.m1": "End-to-end commands from parsing to packaging",
    "metrics.m2": "OpenAPI, PDF, Office, Markdown, HTML &amp; source code",
    "metrics.m3": "Built-in agent tools for Claude Code, Cursor &amp; Codex",
    "metrics.m4": "Docker containers or external API keys required",
    "caps.title": "Everything api-forge can do, in one local toolchain.",
    "caps.lead": "Six core workflows that take raw API docs and codebases all the way to searchable knowledge, offline previews, mocks, and AI agent tools. Click any command to try it live.",
    "caps.meta": "01 → 06 Core Capabilities",
    "caps.c1.stage": "Input",
    "caps.c1.title": "Multi-Format Document Parsing",
    "caps.c1.desc": "Parse OpenAPI, Swagger, PDF, Office (Word, Excel, PPT), Markdown, HTML, ZIP archives, and remote URLs into clean Markdown and structured Document IR.",
    "caps.c2.stage": "Code",
    "caps.c2.title": "Codebase API Extraction",
    "caps.c2.desc": "Scan TypeScript, JavaScript, Python, and Go repositories with AST and call-graph fusion to extract routes, schemas, and mindmaps—even when docs are missing.",
    "caps.c3.stage": "Knowledge",
    "caps.c3.title": "Local Knowledge Base &amp; RAG",
    "caps.c3.desc": "Index specs into domain-isolated SQLite + FTS5 knowledge bases with hybrid search, mandatory citations, incremental sync, ChromaDB/JSONL export, and a Dify API.",
    "caps.c4.stage": "AI Agents",
    "caps.c4.title": "Agent Skills &amp; MCP Server",
    "caps.c4.desc": "Compile OpenAPI specs into SKILL.md, mcp-server.json, and client configs for Claude Code, Cursor, Codex, and Dify—or run ApiForge's built-in 11-tool MCP server.",
    "caps.c5.stage": "Docs UI",
    "caps.c5.title": "Zero-CDN Offline Interactive Docs",
    "caps.c5.desc": "Build a single self-contained preview.html with Scalar UI, interactive SVG call graphs, and doc-vs-code drift views—ready to open locally or share offline.",
    "caps.c6.stage": "Quality",
    "caps.c6.title": "API Lint, Mocks &amp; Evaluation",
    "caps.c6.desc": "Validate OpenAPI specs offline, generate realistic 200/4xx/5xx mock servers, scaffold pytest contract suites, and benchmark knowledge base recall quality.",
    "deploy.title": "Local-first by construction.",
    "deploy.subtitle": "From an engineer's laptop to air-gapped networks, ApiForge keeps source code, specs, and SQLite indexes strictly inside your boundary.",
    "trust.t1": "100% Local Data Residency",
    "trust.d1": "Built on Node 22 native SQLite + FTS5. Source code, documents, and indexes never leave your machine unless you explicitly configure a remote endpoint.",
    "trust.t2": "Sandboxed &amp; Private by Default",
    "trust.d2": "File operations stay within your workspace directory; local HTTP/SSE servers bind to 127.0.0.1 with Bearer auth; external plugins stay off unless opted in.",
    "trust.t3": "Scriptable &amp; Automation-Ready",
    "trust.d3": "Every command outputs clean human text, structured JSON, or streaming NDJSON with dry-run previews—easy to compose into shell scripts, IDEs, and CI workflows.",
    "trust.t4": "Open Standards First",
    "trust.d4": "Zero proprietary lock-in: every output uses open formats including OpenAPI 3.0.3, JSON Schema, MCP v2 manifests, Markdown, and portable pytest suites.",
    "faq.title": "Frequently asked questions.",
    "faq.lead": "Key details on local execution, supported formats, and AI agent integration.",
    "faq.q1": "Does api-forge require Docker, a vector database, or cloud API keys?",
    "faq.a1": "No. api-forge runs 100% locally on Node.js 22+ using native SQLite and FTS5 for full-text and hybrid retrieval. No Docker containers, external vector databases, or cloud LLM keys are required.",
    "faq.q2": "Which document formats and programming languages are supported?",
    "faq.a2": "You can parse OpenAPI 3.x, Swagger, PDF, Office files (Word, Excel, PowerPoint), Markdown, HTML, XML, ZIP archives, and remote URLs. For source code, read-code analyzes TypeScript, JavaScript, Python, and Go repositories.",
    "faq.q3": "Which AI coding assistants and agent frameworks work with api-forge?",
    "faq.a3": "The package command generates Anthropic SKILL.md, mcp-server.json, and ready-to-import configs for Claude Code, Cursor, Codex, and Dify. You can also attach api-forge's built-in 11-tool MCP v2 server via stdio, HTTP, or SSE.",
    "faq.q4": "Can I share generated API documentation in an air-gapped or offline environment?",
    "faq.a4": "Yes. The preview command compiles a single self-contained preview.html using Scalar UI with zero external CDN requests, including interactive call graphs and doc-vs-code drift inspection.",
    "cta.title": "Build your local API intelligence layer.",
    "cta.subtitle": "Download the latest release from GitHub, try all 16 commands interactively in the CLI Playground, or browse the source repository.",
    "cta.download": "Download on GitHub Releases",
    "cta.playground": "Open CLI Playground →",
    "pg.title": "Explore all 16 api-forge commands.",
    "pg.subtitle": "Switch between Linux, macOS, and Windows terminals, toggle text / json / ndjson formats and flags, or read live GitHub documentation side by side.",
    "pg.platform": "Platform",
    "pg.cmdTitle": "Executable Commands &amp; Flags",
    "pg.listTitle": "Commands",
    "pg.flagsTitle": "Command Flags",
    "pg.docsTitle": "Repo Docs",
    "pg.docsMatched": "Matched",
    "pg.docsFull": "Full README",
    "footer.tagline": "Local-first API intelligence and knowledge toolchain. Turn specs and source code into agent-ready tools with zero cloud dependency.",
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
    "footer.mcpTools": "MCP v2 Tools (11) ↗",
    "footer.cliRef": "Interactive CLI Playground",
    "footer.repo": "Repository ↗",
    "footer.issues": "Issues ↗",
    "footer.prs": "Pull Requests ↗",
    "footer.changelog": "Releases ↗"
  },
  zh: {
    "common.skip": "跳转到主内容",
    "meta.titleIndex": "api-forge — 面向 API 智能的本地编译器、SQLite RAG 与 MCP 工具链",
    "meta.titlePlayground": "CLI 终端 — api-forge 交互式终端与实时仓库文档",
    "metrics.u2": "种格式",
    "metrics.u4": "零云端",
    "pg.searchPlaceholder": "搜索命令或关键词...",
    "pg.manualPlaceholder": "例如：lint、read-code、kb query",
    "pg.outputFormat": "输出格式",
    "pg.globalFlags": "全局参数",
    "pg.defaultArgs": "默认参数",
    "pg.noRequiredFlags": "（无需必填参数）",
    "pg.openReadmeGh": "在 GitHub 查看完整中文文档 ↗",
    "footer.releasesPill": "版本发布",
    "footer.copyright": "© 2026 api-forge · 开源本地优先工具链 · Node.js >= 22.13",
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
    "hero.title": "面向 API 智能的本地编译器。",
    "hero.subtitle": "将 OpenAPI 规范、技术文档与源码仓库本地转化为可检索知识库、离线交互文档、Mock 服务与 AI Agent 工具 —— 零云端依赖，零 Docker。",
    "hero.ctaDownload": "下载 Releases",
    "hero.ctaDocs": "查看完整文档 ↗",
    "hero.demoNote": "终端交互演示 · 原生支持 Linux、macOS 与 Windows 本地运行",
    "hero.tryPlayground": "打开 CLI 终端 →",
    "common.copy": "复制",
    "common.copied": "已复制",
    "common.run": "运行",
    "scene.cli": "本地 CLI",
    "scene.cicd": "校验与 Mock",
    "scene.harness": "Agent MCP",
    "scene.rag": "RAG 检索",
    "metrics.m1": "条端到端命令，覆盖解析、检索、预览与打包",
    "metrics.m2": "种输入格式，支持 OpenAPI、PDF、Office 与主流源码",
    "metrics.m3": "个内置 MCP v2 工具，直连 Claude Code、Cursor 与 Codex",
    "metrics.m4": "云端或 Docker 依赖，纯本地 SQLite + FTS5 运行",
    "caps.title": "一套本地工具链，覆盖 API 智能全流程。",
    "caps.lead": "六大核心能力，带你从原始文档与代码仓库出发，一站式产出可溯源知识库、离线交互文档、Mock 服务与 AI Agent 工具包。点击任意命令即可直达终端体验。",
    "caps.meta": "01 → 06 核心功能清单",
    "caps.c1.stage": "多源输入",
    "caps.c1.title": "多格式文档与规范解析",
    "caps.c1.desc": "将 OpenAPI、Swagger、PDF、Office（Word/Excel/PPT）、Markdown、HTML、ZIP 与远程网页统一解析为清晰的 Markdown 与结构化文档中间层。",
    "caps.c2.stage": "源码提取",
    "caps.c2.title": "代码仓库接口与调用链提取",
    "caps.c2.desc": "通过 AST 与调用图融合分析 TypeScript、JavaScript、Python 与 Go 仓库，即使缺少文档也能自动提取路由、Schema 与接口导图。",
    "caps.c3.stage": "知识库",
    "caps.c3.title": "本地可溯源知识库与 RAG",
    "caps.c3.desc": "基于 SQLite + FTS5 构建按域隔离的本地知识库，支持混合检索、强制引用出处、增量同步、ChromaDB/JSONL 导出与 Dify 检索接口。",
    "caps.c4.stage": "AI 接入",
    "caps.c4.title": "Agent Skill 与 MCP 工具服务",
    "caps.c4.desc": "将任意 OpenAPI 规范打包为 SKILL.md 及 Claude Code、Cursor、Codex、Dify 配置，或一键启动内置 11 工具 MCP 服务。",
    "caps.c5.stage": "离线文档",
    "caps.c5.title": "零外网离线交互文档",
    "caps.c5.desc": "生成单文件、零 CDN 依赖的交互式 preview.html，内置 Scalar 界面、交互式调用链视图与文档/代码差异对比，离线即可分享。",
    "caps.c6.stage": "质量保障",
    "caps.c6.title": "规范校验、Mock 与契约评估",
    "caps.c6.desc": "离线校验 OpenAPI 规范，自动生成 200/4xx/5xx 语义 Mock 与本地模拟服务，产出 pytest 契约用例并评估知识库召回质量。",
    "deploy.title": "从架构底层坚持本地优先。",
    "deploy.subtitle": "无论是个人开发机还是私有内网环境，ApiForge 始终将源码、接口规范与 SQLite 索引严格留在你的边界之内。",
    "trust.t1": "100% 本地数据驻留",
    "trust.d1": "基于 Node 22 原生 SQLite + FTS5 构建。除非你显式配置外部端点，源码、文档与检索索引绝不离开本机。",
    "trust.t2": "默认沙箱与隐私保护",
    "trust.d2": "文件读写严格限定在工作目录内；本地 HTTP/SSE 服务默认绑定 127.0.0.1 并启用 Bearer 鉴权；外部插件默认关闭。",
    "trust.t3": "面向脚本与自动化流水线",
    "trust.d3": "所有命令均支持可读文本、结构化 JSON 与流式 NDJSON 输出，并提供 dry-run 预演，轻松融入脚本、IDE 与 CI 流程。",
    "trust.t4": "全面拥抱开放标准",
    "trust.d4": "拒绝私有锁定：所有产物均遵循 OpenAPI 3.0.3、JSON Schema、MCP v2 协议、Markdown 与可移植 pytest 用例标准。",
    "faq.title": "常见问题",
    "faq.lead": "关于本地运行环境、支持格式与 AI Agent 集成的核心说明。",
    "faq.q1": "api-forge 是否需要 Docker、外置向量数据库或云端 API Key？",
    "faq.a1": "不需要。api-forge 基于 Node.js 22+ 内置的原生 SQLite 与 FTS5 纯本地运行，零 Docker 容器、零外置向量库、无需任何云端密钥即可开箱使用。",
    "faq.q2": "支持解析哪些文档格式和源码语言？",
    "faq.a2": "文档侧支持 OpenAPI 3.x、Swagger、PDF、Office（Word/Excel/PowerPoint）、Markdown、HTML、XML、ZIP 归档与远程 URL；代码侧支持分析 TypeScript、JavaScript、Python 与 Go 仓库。",
    "faq.q3": "可以无缝接入哪些 AI 编程助手与 Agent 平台？",
    "faq.a3": "package 命令可一键生成 Anthropic SKILL.md、mcp-server.json 以及 Claude Code、Cursor、Codex 和 Dify 配置文件；也可通过 stdio / HTTP / SSE 直接挂载内置 11 工具 MCP v2 服务。",
    "faq.q4": "生成的交互式 API 文档能否在离线或内网环境打开？",
    "faq.a4": "完全可以。preview 命令产出单个零 CDN 依赖的离线 preview.html，内置 Scalar 界面、交互式调用图与文档/代码差异视图，拷贝给团队成员即可直接双击查看。",
    "cta.title": "构建属于你的本地 API 智能层。",
    "cta.subtitle": "前往 GitHub Releases 下载最新版本，在 CLI 终端交互体验全部 16 条命令，或直接查阅源码仓库。",
    "cta.download": "前往 GitHub Releases 下载",
    "cta.playground": "进入 CLI 终端 →",
    "pg.title": "在线体验全部 16 条 api-forge 命令。",
    "pg.subtitle": "自由切换 Linux / macOS / Windows 终端，组合 text / json / ndjson 输出格式与参数，并在右侧实时同步查阅 GitHub 仓库文档。",
    "pg.platform": "平台仿真",
    "pg.cmdTitle": "可执行命令与参数",
    "pg.listTitle": "功能与命令",
    "pg.flagsTitle": "指令参数",
    "pg.docsTitle": "仓库文档",
    "pg.docsMatched": "当前命令",
    "pg.docsFull": "完整 README",
    "footer.tagline": "本地优先的 API 智能解析与知识库工具链：零云端依赖，将文档与源码转化为 AI 可调用的资产与工具。",
    "footer.colProduct": "产品",
    "footer.colDev": "开发者",
    "footer.colOss": "开源项目",
    "footer.overview": "产品首页",
    "footer.playground": "CLI 终端",
    "footer.docs": "完整文档 ↗",
    "footer.download": "下载 Releases ↗",
    "footer.quickstart": "快速上手与 README ↗",
    "footer.mcpTools": "MCP v2 工具 (11) ↗",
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
    const saved = localStorage.getItem("apiforge_lang");
    if (saved === "zh" || saved === "en") return saved;
    if (navigator.language && navigator.language.toLowerCase().startsWith("zh")) {
      return "zh";
    }
  } catch {}
  return "en";
}

export function applyLanguage(lang, { syncUrl = false } = {}) {
  currentLang = lang === "zh" ? "zh" : "en";
  document.documentElement.lang = currentLang === "zh" ? "zh-CN" : "en";
  document.body.setAttribute("data-lang", currentLang);
  try {
    localStorage.setItem("apiforge_lang", currentLang);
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
    if (dict[key]) el.innerHTML = dict[key];
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    const key = el.getAttribute("data-i18n-placeholder");
    if (dict[key]) el.setAttribute("placeholder", dict[key]);
  });
  document.querySelectorAll("[data-i18n-aria-label]").forEach((el) => {
    const key = el.getAttribute("data-i18n-aria-label");
    if (dict[key]) el.setAttribute("aria-label", dict[key]);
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
        readme: "https://github.com/my-viggo-pod/api-forge/blob/master/README.zh-CN.md",
        quickstart: "https://github.com/my-viggo-pod/api-forge/blob/master/README.zh-CN.md#%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B",
        mcp: "https://github.com/my-viggo-pod/api-forge/blob/master/README.zh-CN.md#%E8%87%AA%E8%BA%AB-mcp-server"
      }
    : {
        readme: "https://github.com/my-viggo-pod/api-forge/blob/master/README.md",
        quickstart: "https://github.com/my-viggo-pod/api-forge/blob/master/README.md#quick-start",
        mcp: "https://github.com/my-viggo-pod/api-forge/blob/master/README.md#mcp-server"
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
  macos: "git clone https://github.com/my-viggo-pod/api-forge.git && cd api-forge && npm ci && npm run build",
  linux: "git clone https://github.com/my-viggo-pod/api-forge.git && cd api-forge && npm ci && npm run build",
  windows: "git clone https://github.com/my-viggo-pod/api-forge.git; cd api-forge; npm ci; npm run build"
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
