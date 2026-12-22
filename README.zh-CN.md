<div align="center">

# Spec2Agent

**本地优先的 API 智能解析与 RAG 知识库工具链。**<br />
将 OpenAPI 规范、多格式技术文档与后端源码编译为可溯源知识库、离线验证资产与 AI Agent 工具——零云端依赖、零 Docker 依赖。

<p>
  <a href="https://github.com/my-viggo-pod/spec2agent/actions/workflows/ci.yml"><img src="https://github.com/my-viggo-pod/spec2agent/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/my-viggo-pod/spec2agent/releases"><img src="https://img.shields.io/github/v/release/my-viggo-pod/spec2agent?include_prereleases&color=bc9bff" alt="Releases" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.13.0-18181b?logo=node.js&logoColor=white" alt="Node.js >= 22.13.0" />
  <img src="https://img.shields.io/badge/MCP-SDK%20v2-18181b" alt="MCP SDK v2" />
  <img src="https://img.shields.io/badge/offline--first-SQLite%20%2B%20FTS5-18181b" alt="Offline-First" />
</p>

<p>
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

</div>

---

## 为什么选择 Spec2Agent？

团队的接口信息往往散落在 OpenAPI、PDF、Office 文档和后端源码中。Spec2Agent 在本地将它们统一编译为确定、可验证、可直接接入 AI Agent 的工程资产：

- **文档与代码融合** — 支持离线解析 PDF、Office（14 种格式，基于 `@firecrawl/anydoc`）、Markdown、YAML/JSON、HTML 与安全 ZIP，并结合 TypeScript / JavaScript / Python / Go AST 与调用图生成规范 OpenAPI 3.0.3 IR。
- **零 Docker 本地 RAG** — 默认基于 Node 22 内置 `node:sqlite` + FTS5（可选 `WeKnora-lite`）构建域隔离知识库，提供加权 RRF 检索、强制引用溯源、QA 召回评测以及兼容 Dify 的 `POST /retrieval` 接口。
- **离线预览与契约验证** — 生成零 CDN 单文件 `preview.html`（Scalar + 交互式 SVG 树），支持 OpenAPI Lint（`@redocly/cli` 或离线内置引擎）、`200`/`4xx`/`5xx` 确定性 Mock 以及 `pytest` / `schemathesis` 契约测试脚手架。
- **Agent 封装与内置 MCP Server** — 离线产出 `SKILL.md`（`anthropic` / `enterprise`）、`mcp-server.json` 及 Claude Code / VS Code / Cursor / Codex / Dify / GitHub 客户端配置；内置 13 工具 MCP SDK v2 服务端（`stdio` / `http` / `sse`）。
- **严谨的 CLI 契约** — 所有子命令统一支持 `--json`、`--ndjson`、`--dry-run`、`--workdir` 路径沙箱与 `0`–`9` 规范退出码。

## 快速开始

环境要求：**Node.js `>= 22.13.0`**（需内置 `node:sqlite` + FTS5）。核心链路无需 Docker、无需联网、无需外部 LLM Key。

通过 GitHub Release 安装全平台通用 Node.js 发行包（macOS / Linux / Windows 通用，无需独立 `.exe` 或原生二进制）：

```bash
npm install -g https://github.com/my-viggo-pod/spec2agent/releases/download/v0.1.0/spec2agent-0.1.0.tgz
```

或从源码构建：

```bash
git clone https://github.com/my-viggo-pod/spec2agent.git
cd spec2agent
npm ci && npm run build
```

基于示例 OpenAPI 规范体验核心工作流：

```bash
# 1. 将规范入库至本地 SQLite FTS5 域隔离知识库
./bin/spec2agent ingest --source ./website/fixtures/payments-openapi.yaml --domain api

# 2. 执行带引用溯源的本地检索
./bin/spec2agent kb query --q "refund idempotency" --domain api --top-k 3

# 3. 为 Claude / Cursor / Codex / Dify 封装 SKILL.md 与 MCP 清单
./bin/spec2agent package --input ./website/fixtures/payments-openapi.yaml --output ./out/assets --clients claude,cursor,codex,dify

# 4. 生成零 CDN 离线 HTML 文档预览
./bin/spec2agent preview --input ./website/fixtures/payments-openapi.yaml --output ./out/preview --lang zh
```

## CLI 命令总览

全部命令均支持全局标志：`--workdir <dir>`、`--json`、`--ndjson`、`--format text|json|ndjson` 与 `--dry-run`。

| 命令 | 说明 | 常用参数 |
| :--- | :--- | :--- |
| `spec2agent parse` | 解析多格式文档、压缩包或 URL 为 `DocumentIR` / Markdown / OpenAPI | `--input`, `--url`, `--emit ir\|markdown\|openapi`, `--ocr auto\|force\|off`, `--output` |
| `spec2agent read-code` | 从源码提取 `ApiSpecIR`、`api.md`、`CallGraphIR` 与 `mindmap.json` | `--entry`, `--lang ts\|js\|python\|go\|auto`, `--emit openapi\|md\|all`, `--with-call-graph`, `--with-mindmap`, `--doc-spec` |
| `spec2agent ingest` | 幂等入库至域隔离本地知识库（支持 `--reparse` 与召回评测） | `--source`, `--domain api\|design\|intel`, `--driver local-sqlite\|weknora-lite`, `--db`, `--chunker`, `--reparse` |
| `spec2agent export-rag` | 离线切分并导出 ChromaDB / JSONL 资产包，或推送至目标插件 | `--input`, `--output`, `--emit chroma\|jsonl\|both`, `--domain`, `--embedding-engine`, `--target-plugin` |
| `spec2agent kb sync` | 按内容哈希将单域知识库增量同步至目标目录 | `--target`, `--domain`, `--since`, `--driver`, `--db` |
| `spec2agent kb query` | 执行加权 RRF、规划检索或内存 BM25 检索，返回强制非空 `citations` | `--q`, `--domain`, `--top-k`, `--retrieval rrf\|planned\|bm25-memory`, `--driver`, `--db` |
| `spec2agent kb recall-test` | 基于 QA JSONL 执行只读召回评测（`HitRate` / `MRR` / `NDCG@10`）与归因 | `--dataset`, `--domain`, `--top-k`, `--with-attribution`, `--driver`, `--db` |
| `spec2agent kb serve-dify` | 启动兼容 Dify External Knowledge Base 的 `POST /retrieval` 环回服务 | `--host` (`127.0.0.1`), `--port` (`3810`), `--auth-token`, `--driver`, `--db` |
| `spec2agent package` | 离线封装 `SKILL.md`、`mcp-server.json`、`skills-batch.json` 与多客户端清单 | `--input`, `--output`, `--name`, `--template anthropic\|enterprise`, `--clients claude,vscode,cursor,codex,dify,github` |
| `spec2agent preview` | 生成自包含零 CDN 离线 `preview.html`（Scalar + 交互式 SVG 树） | `--input`, `--code-spec`, `--output`, `--renderer scalar\|basic`, `--lang zh\|en`, `--serve` |
| `spec2agent lint` | 通过 `@redocly/cli` 校验 OpenAPI 规范，缺失时自动降级离线内置校验 | `--input`, `--engine auto\|redocly\|builtin`, `--strict` |
| `spec2agent gen-mock` | 生成确定性 `200`/`4xx`/`5xx` Mock，并可选启动本地 Mock 服务 | `--input`, `--output`, `--strategy default\|semantic`, `--engine builtin\|prism`, `--serve` |
| `spec2agent gen-eval` | 生成 Python `pytest` 契约测试套件或委托 `schemathesis` 执行属性测试 | `--input`, `--output`, `--target mock\|live`, `--base-url`, `--run-smoke`, `--gate-mode off\|smoke` |
| `spec2agent mcp` | 启动 Spec2Agent 自身 MCP SDK v2 服务（暴露 `13` 个工具） | `--transport stdio\|http\|sse`, `--tool-mode individual\|dynamic`, `--host`, `--port`, `--auth-token` |
| `spec2agent describe` | 输出所有命令、参数、退出码与 MCP 工具的机器可读 JSON 清单 | `--command <name>`, `--json` |
| `spec2agent doctor` | 诊断 Node.js 运行时、可选本地 Worker、工具链与环境变量状态 | `--json` |
| `spec2agent exit-codes` | 输出规范退出码（`0`–`9`）与可重试语义注册表 | `--json` |

> `spec2agent publish` 为保留占位命令，当前返回 `NOT_IMPLEMENTED`（退出码 `9`）。离线静态站点导出可使用 `export-rag --use-plugins --target-plugin static-site`。

## 自身 MCP Server

Spec2Agent 内置无外部依赖的 MCP SDK v2 服务端（默认 `stdio`，或绑定 `127.0.0.1:3800` 的 Bearer 鉴权 `http`/`sse`）：

```json
{
  "mcpServers": {
    "spec2agent": {
      "command": "node",
      "args": ["/path/to/spec2agent/bin/spec2agent", "mcp", "--transport", "stdio"]
    }
  }
}
```

- **13 个内置工具**：`spec2agent_parse`、`spec2agent_read_code`、`spec2agent_export_rag`、`spec2agent_ingest`、`spec2agent_kb_sync`、`spec2agent_kb_query`、`spec2agent_kb_recall_test`、`spec2agent_gen_mock`、`spec2agent_gen_eval`、`spec2agent_preview`、`spec2agent_package`、`spec2agent_lint`、`spec2agent_doctor`。
- **动态工具模式**：指定 `--tool-mode dynamic` 可收敛为 `search_tools` + `execute_tool`，节省 Agent 上下文窗口。
- **鉴权保护**：`http` / `sse` 模式强制校验 `--auth-token` 或 `SPEC2AGENT_MCP_TOKEN`（缺失时以退出码 `8` `AUTH_REQUIRED` 拒绝启动，未授权请求返回 `401`）。

## 开发与校验

```bash
npm run typecheck         # 校验 src/ 与 tests/ 类型
npm run typecheck:strict  # 严格校验未使用的局部变量与参数
npm run build             # 清理并编译 TypeScript 至 dist/
npm test                  # 运行全量 Vitest 测试套件
npm run check             # CI 门禁：typecheck + strict + build + test
npm run pack:verify       # 校验发布 tarball 与解包后的 CLI 可执行文件
```

<details>
<summary><strong>源码目录结构（<code>src/</code>）</strong></summary>

| 目录 | 职责 |
| :--- | :--- |
| `src/core/` | 退出码注册表（`0..9`）、CLI 信封工具、Schema 校验、SSRF 防护与路径沙箱 |
| `src/ir/` | Canonical IR 定义与哈希工具（`DocumentIR`、`ApiSpecIR`、`CallGraphIR`、`ProvenanceEnvelope`） |
| `src/cli/` | CLI 入口、子命令路由与处理器（`src/cli/commands/`） |
| `src/dispatcher/` | 统一 `CommandDispatcher` 与执行钩子编排 |
| `src/seams/` | 默认关闭的插件治理门控（`plugins.enabled_default = false`）与 `ExecutionHook` |
| `src/runtime/` | 窄 IO `SubprocessRunner` 与本地 Worker 生命周期管理 |
| `src/ingestion/` | 文档解析（`doc-parser/`）、代码 AST/图谱提取（`code-intel/`）与多源连接器 |
| `src/knowledge/` | 自适应/模块切分、嵌入策略、SQLite FTS5 / WeKnora-lite 驱动与召回评测 |
| `src/assets/` | `SKILL.md` / MCP 封装（`packager/`）、客户端清单与内置 CLI Skill 目录 |
| `src/verification/` | 离线 `preview.html` 生成、确定性 Mock 服务与 `pytest` 契约测试生成器 |
| `src/llm/` | 可选 BYOK `bridge-llm` 增强内核（无 Key 时静默跳过） |
| `src/mcp/` | 自身 MCP v2 服务端（`stdio` / `http` / `sse`）与 13 个工具绑定 |

</details>

<details>
<summary><strong>可选本地 Worker（Python / Go / Rust）</strong></summary>

核心 TypeScript 链路在 Node 22 下开箱即用；按需通过以下脚本构建异构 Worker（产物写入已 gitignore 的 `.tools/`）：

| 脚本 | 作用 | 目标产物 |
| :--- | :--- | :--- |
| `scripts/build-doc-workers.sh` | 编译 Rust `pdf-inspector` | `.tools/bin/detect-pdf`, `.tools/bin/pdf2md` |
| `scripts/build-code-workers.sh` | 编译 Go AST 提取器（需 Go `>= 1.21`） | `.tools/bin/go-ast-extractor` |
| `scripts/setup-markitdown-venv.sh` | 创建隔离 MarkItDown Python venv（零云 OCR） | `.tools/venv-markitdown/bin/python` |
| `scripts/setup-paddleocr-venv.sh` | 创建隔离 PaddleOCR Python venv | `.tools/paddleocr-venv/bin/python` |
| `scripts/build-weknora-lite.sh` | 编译本地 `WeKnora-lite`（需 Go `>= 1.26` + CGO） | `.tools/bin/WeKnora-lite` |

</details>

<details>
<summary><strong>常用环境变量</strong></summary>

完整示例模板见仓库根目录 `.env.example`。

| 环境变量 | 说明 |
| :--- | :--- |
| `MCP_TRANSPORT` / `SPEC2AGENT_MCP_TOKEN` | `spec2agent mcp` 默认传输模式（`stdio`/`http`/`sse`）与 Bearer Token |
| `SPEC2AGENT_EMBEDDING_URL` | 本地环回自托管嵌入服务地址（如 Ollama / OpenAI-compatible 端点） |
| `SPEC2AGENT_WEKNORA_LITE_URL` / `SPEC2AGENT_WEKNORA_LITE_BIN` / `SPEC2AGENT_PREFER_WEKNORA_LITE` | 指定或优先使用本地 `WeKnora-lite` 驱动 |
| `SPEC2AGENT_DIFY_KB_TOKEN` | `spec2agent kb serve-dify` 默认 Bearer Token |
| `SPEC2AGENT_CBM_BIN` | 覆盖 `codebase-memory-mcp` 可执行文件路径 |
| `SPEC2AGENT_PYTHON_BIN` / `SPEC2AGENT_GO_AST_BIN` / `SPEC2AGENT_GO_BIN` | 覆盖 Python 解释器或 Go AST Worker 路径 |
| `SPEC2AGENT_MARKITDOWN_PYTHON` / `SPEC2AGENT_OCR_CMD` / `SPEC2AGENT_ANYDOC_CMD` / `SPEC2AGENT_DETECT_PDF_BIN` / `SPEC2AGENT_PDF2MD_BIN` | 覆盖文档解析 Worker 路径 |
| `SPEC2AGENT_OPENAPI_MCP_GEN_BIN` / `SPEC2AGENT_REDOCLY_BIN` / `SPEC2AGENT_PRISM_BIN` / `SPEC2AGENT_SCHEMATHESIS_BIN` | 覆盖上游可选 CLI 工具路径 |
| `SPEC2AGENT_ALLOW_LOOPBACK_FETCH` | 设为 `1` 时允许 `parse --url` / 连接器抓取环回 HTTP（默认因 SSRF 防护禁止） |
| `SPEC2AGENT_ALLOW_LOOPBACK_PUSH` / `SPEC2AGENT_TARGET_TOKEN` | 允许 Dify / RAGFlow 推送至环回 HTTP；`--target-token` 环境变量回退 |
| `SPEC2AGENT_DEFAULT_BASE_URL` / `SPEC2AGENT_TARGET_BASE_URL` / `SPEC2AGENT_BASE_URL` / `SPEC2AGENT_TARGET` | 默认目标 API Base URL 及 `pytest` 契约测试运行模式（`mock`/`live`） |
| `SPEC2AGENT_SPEC_ROOT` | 覆盖相邻 `api-forge-spec` OpenSpec 规格仓路径 |

</details>

## 落地页与文档

- **静态落地页与 CLI 终端**：见 [`website/`](./website/)，内置基于真实 `bin/spec2agent` 捕获的输出（`website/scripts/sync-repo-truth.mjs`）与 Playwright E2E 测试（`website/e2e/website.spec.mjs`）。
- **离线融合文档发布**：通过 `.github/workflows/publish-fusion-docs.yml`（`workflow_dispatch`）一键构建零 CDN API 文档并发布至 GitHub Pages。
- **OpenSpec 校验**：通过 `openspec doctor && openspec validate --all --strict` 校验关联规格。

## 许可证

[MIT](./LICENSE)
