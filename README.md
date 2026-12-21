# ApiForge — API Intelligence & RAG Knowledge Base Builder

ApiForge（API 熔炉）是一个以 TypeScript / Node.js 为控制面的离线优先 API 智能解析与 RAG 知识库构建工具链：将多格式技术文档与多语言源码解析为规范 OpenAPI 3.0.3 Schema、本地隔离 RAG 知识库、离线 HTML 预览 / Mock / Pytest 契约验证资产，以及可供 AI Agent 直接调用的 Skill/MCP 封装与自身 MCP Server。

## 环境要求

- **Node.js**：`>= 22.13.0`（默认本地 RAG 驱动依赖 Node 22 内置 `node:sqlite` + FTS5）。
- **个人离线零 Docker 运行**：无需 Docker、无需外网、无需外部 LLM Key 即可运行核心链路（文档解析、代码读取、本地 SQLite+FTS5 入库/查询/召回评测、Skill/MCP 封装、离线 Preview/Mock/Eval 与自身 MCP Server）。
- **可选异构 Worker 运行时**：
  - Python 3（ZIP 安全解压、Python AST 提取、`pytest` + `jsonschema` 契约冒烟、可选 MarkItDown / PaddleOCR 隔离 venv）。
  - Go >= 1.21（编译 Go AST Worker；编译可选 `WeKnora-lite` 需 Go >= 1.26.0 + CGO）。
  - Rust / Cargo（编译本地 `pdf-inspector` 二进制 `detect-pdf` / `pdf2md`）。

## 架构概览

- **Control Plane 主壳（TypeScript / Node.js）**：CLI Wire 契约（`0..9` 规范退出码、`--json`/`--ndjson` 信封、stderr 隔离、`--workdir` 路径沙箱）、Canonical IR（`DocumentIR` / `ApiSpecIR` / `CallGraphIR` / `ProvenanceEnvelope`）、`CommandDispatcher` 与 `ExecutionHook` 接缝、`SubprocessRunner` 窄 IO 进程隔离、BYOK `bridge-llm: 1.0` 内核（无 Key 时 `completeOptional()` 静默跳过）。
- **多格式文档解析（F1）**：
  - 核心 7 类离线解析：Rust `pdf-inspector`（PDF 智能分类与文本抽取）+ 本地隔离 `PaddleOCR`（按需选择性 OCR 与编码损坏回退）、`@firecrawl/anydoc`（Office 14 格式转 Markdown）、原生 Markdown / YAML / JSON / CSV 解析器。
  - 扩展 8–15 类源：隔离 Python `MarkItDown`（HTML、`.ipynb`、`.msg`、YouTube URL，强制 `enable_plugins=False` 零云 OCR）、原生 XML / 图片音频离线元数据（含 SHA-256）、安全递归 ZIP（防路径穿越/符号链接/Zip Bomb，限 200 条目 / 64 MiB / 深度 <= 3）、网页快照留存（`.api-forge/snapshots/` + SSRF 拦截）。
  - 策略与插件扩展：提供非默认热插拔结构化配置/日志解析策略 `StructuredConfigLogParserStrategy`（`.ini`/`.conf`/`.log`/`.apiforge-doc`，通过 `ParserEngineRegistry` 按需注册）；可选沙箱输入插件与多源连接器框架（默认 `plugins.enabled_default = false`，需显式 `--use-plugins --plugin <id>` 开启，插件入口严格隔离在插件自身目录内），提供 `LocalDirConnector` / `WebUrlConnector` / `RssFeedConnector`、9 源元数据注册表与增量防重入同步。
- **代码智能读取（F2）**：TS/JS（`ts-morph`，`.d.ts` 优先）、Python（标准库 `ast.parse`，`.pyi` 优先，含 FastAPI/Flask 路由）、Go（标准库 `go/parser` + `go/ast`，含 `net/http`/Gin/Echo/Chi 路由）、只读 `codebase-memory-mcp` 图谱增强（不可达时降级 `"no_call_graph"`；无原生 AST 语言自动回退 `"ast_fallback_graph"`），融合产出 `ApiSpecIR`、`api.md`、`CallGraphIR` 与 `mindmap.json`。
- **RAG 知识库与召回评测（F3 / F9 / F10 / F11 / F15）**：`RagEngineDriver` 同契约双驱动（默认零 Docker `LocalSqliteFtsDriver` + 可选本地受控 `WeKnoraLiteDriver`）、6 档自适应切分与父子分块、模块聚合切分策略（`--chunker module`）、零网络本地 ONNX 嵌入策略（`--embedding-engine local-onnx`，阻断远端模型下载）、`--with-retrieval-hints`、ChromaDB/JSONL 导出、单域隔离加权 RRF（`k=60`，`keyword_weight=0.3`）/ 规则查询规划检索（`--retrieval planned`）/ 内存 BM25 检索（`--retrieval bm25-memory`）、只读 QA 召回评测与 OHR-Bench 级联归因（`ocr_error` / `chunking_loss` / `embedding_miss` / `unknown`），以及 9 引擎输出工厂（`OutputEngineFactory` / `OutputDriverRegistry`）与 Dify / RAGFlow（SSRF 防护 + Bearer 鉴权）/ 离线静态站点发布插件。
- **资产封装、验证与自身 MCP Server（F4 / F5 / F16）**：离线生成目标 API 的 `SKILL.md`（支持 `anthropic` 与 `enterprise` 模板）、`mcp-server.json`、`skills-batch.json` 及多 AI 客户端导入配置（`claude` / `vscode` / `cursor` / `codex` / `dify`），暴露与 11 个自身 MCP Tool 1:1 对应的 CLI Skill 目录（`getEmbeddedCliSkills`）并内置目标 API 工具一致性校验（`verifySkillMcpParity`）；离线单文件融合 `preview.html`（默认内联 `@scalar/api-reference` + `markmap` 三视图零 CDN、双主题、`@zh`/`@en` 回退与 `basic` 确定性降级）、每端点 3 套确定性 Mock（`200`/`4xx`/`5xx`，支持 `default` 与 `semantic` 语义业务数据策略）与 `127.0.0.1` Mock Server、Python `pytest` 契约套件与 `smoke` 门禁；内置无 Redis 的自身 MCP Server（MCP SDK v2，`2026-07-28` + `2025-11-25` 双代兼容，`stdio` / `http` / `sse` 与 `--tool-mode individual|dynamic`）。
- **可选扩展路线（未在本仓实现）**：多 App 联动与订阅门控（Optional Wave O1：F7 EvoSim 导出、A7/A8 平台调度、4-of-4 Gate）及企业级安全/审计/容器隔离（Optional Wave O2：B3–B8、GPU MinerU、A5）归档于规格仓可选清单 `roadmap/optional-waves/`，按需启用。

### 源码目录结构（`src/`）

| 模块目录 | 职责 |
| :--- | :--- |
| `src/core/` | 退出码注册表（`0..9`）、CLI 参数/信封工具、Schema 校验、SSRF 校验与路径沙箱 |
| `src/ir/` | Canonical IR 定义与哈希工具（`DocumentIR`、`ApiSpecIR`、`CallGraphIR`、`ProvenanceEnvelope`） |
| `src/cli/` | CLI 入口、子命令路由与各命令处理器（`src/cli/commands/`） |
| `src/dispatcher/` | 统一 `CommandDispatcher` 与可观测性 / 执行钩子编排 |
| `src/seams/` | 扩展点与插件治理接缝（默认关闭的插件门控与 `ExecutionHook`） |
| `src/runtime/` | `SubprocessRunner` 窄 IO 进程隔离与本地 Worker 启动管理 |
| `src/ingestion/` | 文档解析（`doc-parser/`）、代码智能读取（`code-intel/`）与多源连接器（`doc-parser/plugins/connectors/`） |
| `src/knowledge/` | 自适应/模块切分、嵌入策略工厂、SQLite FTS5 / WeKnora-lite 驱动、召回评测与 9 引擎输出 |
| `src/assets/` | Skill/MCP 封装（`packager/`）、多客户端清单与 CLI 内置 Skill 目录 |
| `src/verification/` | 离线 `preview.html` 生成、确定性 Mock Server 与 `pytest` 契约测试生成器 |
| `src/llm/` | BYOK `bridge-llm: 1.0` 可选增强内核（无 Key 时静默跳过） |
| `src/mcp/` | ApiForge 自身 MCP Server（`stdio` / `http` / `sse`）与 11 个内置工具绑定 |

## 安装与构建

```bash
npm install
npm run typecheck         # 校验 tsconfig.json 与 tsconfig.test.json（单独校验测试可用 npm run typecheck:test）
npm run typecheck:strict  # 启用 --noUnusedLocals --noUnusedParameters 严格类型校验
npm run clean             # 清理 dist/ 构建产物
npm run build             # 清理并编译 TypeScript（npm prepack 钩子会自动调用）
npm test                  # 运行全量 Vitest 测试套件
npm run check             # 一键执行 typecheck + typecheck:strict + build + test（CI 门禁）
npm run pack:check        # 预览 npm pack 发布清单
bash scripts/verify-release-pack.sh  # 离线解包与 bin/api-forge 端到端冒烟验收
```

### 本地 Worker 与运行环境准备脚本（`scripts/`）

| 脚本 | 作用 | 目标产物（位于 `.tools/`，已 gitignore） |
| :--- | :--- | :--- |
| `scripts/build-doc-workers.sh` | 编译 Rust `pdf-inspector` | `.tools/bin/detect-pdf`, `.tools/bin/pdf2md` |
| `scripts/build-code-workers.sh` | 编译 Go AST 提取器 | `.tools/bin/go-ast-extractor` |
| `scripts/setup-markitdown-venv.sh` | 创建隔离 MarkItDown Python venv | `.tools/venv-markitdown/bin/python` |
| `scripts/setup-paddleocr-venv.sh` | 创建隔离 PaddleOCR Python venv | `.tools/paddleocr-venv/bin/python` |
| `scripts/build-weknora-lite.sh` | 编译本地 `WeKnora-lite`（需 Go >= 1.26 + CGO） | `.tools/bin/WeKnora-lite` |

## CLI 命令总览

全部命令均支持全局标志 `--workdir <dir>`、`--json`、`--ndjson`、`--format text|json|ndjson` 与 `--dry-run`：

| 命令 | 说明 |
| :--- | :--- |
| `api-forge exit-codes` | 输出规范 `0..9` 退出码与错误码注册表 |
| `api-forge parse` | 解析多格式文档、远程 URL 或可选输入插件源为 `DocumentIR` / Markdown / OpenAPI（`--input`/`-i` 或 `--url`, `--emit`, `--ocr`, `--output`/`-o`, `--prefer-engine`, `--enhance`, `--use-plugins`, `--plugin`, `--plugin-dir`） |
| `api-forge read-code` | 提取 TS/JS/Python/Go 或图谱降级代码库为 `ApiSpecIR` / `api.md` / `CallGraphIR` / `mindmap.json`（`--entry`, `--lang ts\|js\|python\|go\|auto\|other` 默认 `auto` 且兼容 `py` 别名, `--emit openapi\|md\|all` 默认 `all`, `--with-call-graph`/`--no-call-graph`, `--with-mindmap`, `--out`, `--out-dir`） |
| `api-forge export-rag` | 离线切分并导出 ChromaDB / JSONL RAG 资产包，支持可选 9 引擎工厂与目标输出插件（`--input`/`-i`, `--output`/`-o` 默认 `./rag-output`, `--emit chroma\|jsonl\|both`, `--domain`, `--strategy auto\|endpoint\|model\|heading\|function\|recursive\|legacy\|parent_child`, `--chunker adaptive\|module`, `--embedding`, `--embedding-url`, `--embedding-engine auto\|noop\|loopback\|local-onnx`, `--parent-child`, `--with-retrieval-hints`, `--preview-chunks`, `--materialize-chroma`, `--use-plugins`, `--target-engine` 支持 9 种向量引擎, `--store-id`, `--target-plugin dify\|ragflow\|static-site`, `--target-url`, `--target-token`, `--dataset-id`） |
| `api-forge ingest` | 幂等入库本地知识库，支持 `--reparse` 与 `--recall-dataset`（`--source`, `--domain`, `--chunk-types`, `--chunker`, `--parent-child`, `--driver`, `--db`, `--embedding`, `--embedding-url`, `--embedding-engine`, `--reparse`, `--recall-dataset`） |
| `api-forge kb sync` | 按内容哈希对目标目录执行增量同步（`--domain`, `--target`, `--since`, `--driver`, `--db`） |
| `api-forge kb query` | 单域隔离加权 RRF / 规划检索 / 内存 BM25 检索，返回强制非空 `citations`（`--q`, `--domain`, `--chunk-types`, `--top-k`, `--driver`, `--db`, `--embedding`, `--embedding-url`, `--embedding-engine`, `--retrieval`） |
| `api-forge kb recall-test` | 基于 QA JSONL 执行只读召回指标评测与可选级联归因（`--domain`, `--dataset`, `--top-k`, `--driver`, `--db`, `--chunker`, `--embedding`, `--embedding-url`, `--embedding-engine`, `--with-attribution`） |
| `api-forge kb serve-dify` | 启动兼容 Dify External Knowledge Base 的 `POST /retrieval` 环回检索服务（`--host` 默认 `127.0.0.1`, `--port` 默认 `3810`, `--auth-token`, `--allow-non-loopback`, `--driver`, `--db`, `--embedding`, `--embedding-url`, `--embedding-engine`） |
| `api-forge package` | 将目标 OpenAPI 3.0.3 离线封装为 `SKILL.md`、`mcp-server.json`、`skills-batch.json` 与多 AI 客户端导入配置（`--input`/`-i`, `--output`/`-o` 默认 `./assets`, `--name`, `--base-url`, `--template anthropic\|enterprise`, `--clients claude,vscode,cursor,codex,dify\|all`, `--mcp-generator builtin\|openapi-mcp-generator`, `--skill`, `--mcp`） |
| `api-forge preview` | 生成自包含零 CDN 离线融合 `preview.html`（Scalar + Markmap 三视图或 `basic`），可选 `--serve` 启动本地服务（`--input`, `--output`, `--category`, `--lang zh\|en` 默认 `zh`, `--renderer scalar\|basic` 默认 `scalar`, `--mindmap`, `--port` 默认 `4000`, `--serve`） |
| `api-forge lint` | 委托 `@redocly/cli` 校验 OpenAPI 规范，缺省时自动降级离线内置校验（`--input`, `--engine auto\|redocly\|builtin`, `--strict`, `--timeout-ms`） |
| `api-forge gen-mock` | 为每个端点生成 `200`/`4xx`/`5xx` 确定性 Mock，支持 `--engine builtin\|prism` 委托 `@stoplight/prism-cli`（`--input`, `--output`, `--port` 默认 `4000`, `--strategy default\|semantic`, `--engine`, `--serve`, `--enhance`） |
| `api-forge gen-eval` | 生成 Python `pytest` 契约测试套件或委托 `schemathesis` 执行属性测试（`--input`, `--output`, `--engine pytest\|schemathesis`, `--target mock\|live`, `--base-url`, `--run-smoke`, `--gate-mode off\|smoke`, `--max-retries`, `--timeout-ms`） |
| `api-forge mcp` | 启动 ApiForge 自身 MCP Server（MCP SDK v2），暴露全部 11 个真实业务工具（`--transport stdio\|http\|sse`, `--tool-mode individual\|dynamic`, `--host`, `--port`, `--auth-token`） |

保留占位命令：`publish`（Optional Wave O1/O2 跨端平台发布扩展，当前返回 `NOT_IMPLEMENTED` / 退出码 `9`；离线静态站点导出可通过 `export-rag --use-plugins --target-plugin static-site` 执行）。

## 自身 MCP Server（`api-forge mcp`）

- **暴露的 11 个工具**：`apiforge_parse`、`apiforge_read_code`、`apiforge_export_rag`、`apiforge_ingest`、`apiforge_kb_sync`、`apiforge_kb_query`、`apiforge_kb_recall_test`、`apiforge_gen_mock`、`apiforge_gen_eval`、`apiforge_preview`、`apiforge_package`（`--tool-mode dynamic` 时收敛为 `search_tools` + `execute_tool`）。
- **传输与鉴权**：
  - 默认 `stdio`（零端口监听、零 stdout 协议污染）。
  - `http`（Streamable HTTP `POST /mcp`）与 `sse`（`GET /sse` + `POST /messages`）默认绑定 `127.0.0.1:3800`，强制校验 `--auth-token` / `APIFORGE_MCP_TOKEN`（缺失时以 `AUTH_REQUIRED` / 退出码 `8` 拒绝启动，未授权请求返回 HTTP `401`）。

## 常用环境变量

完整示例配置见仓库根目录 `.env.example`。

| 环境变量 | 用途 |
| :--- | :--- |
| `MCP_TRANSPORT` / `APIFORGE_MCP_TOKEN` | `api-forge mcp` 默认传输模式（`stdio`/`http`/`sse`）与 Bearer Token |
| `APIFORGE_EMBEDDING_URL` | 本地环回自托管嵌入服务地址（如 Ollama / OpenAI-compatible 环回端点） |
| `APIFORGE_WEKNORA_LITE_URL` / `APIFORGE_WEKNORA_LITE_BIN` / `APIFORGE_PREFER_WEKNORA_LITE` | 指定或优先委托官方 `WeKnora-lite` v0.9.1 驱动地址或二进制路径 |
| `APIFORGE_DIFY_KB_TOKEN` | `api-forge kb serve-dify` 默认 Bearer Token |
| `APIFORGE_CBM_BIN` | 指定 `codebase-memory-mcp` 可执行文件路径 |
| `APIFORGE_PYTHON_BIN` / `APIFORGE_GO_AST_BIN` / `APIFORGE_GO_BIN` | 覆盖 Python 解释器或 Go AST Worker 路径 |
| `APIFORGE_MARKITDOWN_PYTHON` / `APIFORGE_OCR_CMD` / `APIFORGE_ANYDOC_CMD` / `APIFORGE_DETECT_PDF_BIN` / `APIFORGE_PDF2MD_BIN` | 覆盖对应文档解析 Worker 路径 |
| `APIFORGE_OPENAPI_MCP_GEN_BIN` / `APIFORGE_REDOCLY_BIN` / `APIFORGE_PRISM_BIN` / `APIFORGE_SCHEMATHESIS_BIN` | 覆盖 Wave 3 上游 CLI 二进制路径（`openapi-mcp-generator` / `@redocly/cli` / `@stoplight/prism-cli` / `schemathesis`） |
| `APIFORGE_ALLOW_LOOPBACK_FETCH` | 设为 `1` 时允许 `parse --url` 与 URL/RSS 连接器抓取本地环回 HTTP（默认出于 SSRF 防护禁止） |
| `APIFORGE_ALLOW_LOOPBACK_PUSH` / `APIFORGE_TARGET_TOKEN` | 设为 `1` 时允许 Dify/RAGFlow 输出插件推送至本地环回 HTTP（默认禁止）；`APIFORGE_TARGET_TOKEN` 为 `--target-token` 环境变量回退 |
| `APIFORGE_DEFAULT_BASE_URL` / `APIFORGE_TARGET_BASE_URL` | `package` 默认目标 API Base URL 及实时契约/插件目标服务 Base URL 覆盖 |
| `APIFORGE_BASE_URL` / `APIFORGE_TARGET` | 生成的 `pytest` 契约测试套件运行目标地址与模式（`mock`/`live`） |
| `APIFORGE_SPEC_ROOT` / `WEKNORA_DIR` / `PDF_INSPECTOR_DIR` / `MARKITDOWN_SRC` | 配对 OpenSpec 规格仓与 `scripts/*.sh` 本地源码编译目录覆盖 |

## OpenSpec 协同开发

本仓库通过 `openspec/config.yaml`（`store: api-forge-spec`）绑定至相邻规格仓库 `../api-forge-spec`（可通过 `APIFORGE_SPEC_ROOT` 覆盖）：

```bash
openspec doctor
openspec list
openspec validate --all --strict
```

GitHub Actions 已内置 `.github/workflows/publish-fusion-docs.yml`（`workflow_dispatch`），可一键构建零 CDN 离线融合 API 文档并发布至 GitHub Pages。

全量研发路线图（核心主线 Wave 0–3 与可选扩展清单 `roadmap/optional-waves/`）见 `../api-forge-spec/roadmap/ROADMAP.md`。
