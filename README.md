<div align="center">

# Spec2Agent

**Local-first API intelligence and RAG knowledge base toolchain.**<br />
Turn OpenAPI specs, technical docs, and source code into grounded knowledge bases, verification suites, and AI agent tools — with zero cloud or Docker dependency.

<p>
  <a href="https://github.com/my-viggo-pod/spec2agent/actions/workflows/ci.yml"><img src="https://github.com/my-viggo-pod/spec2agent/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/my-viggo-pod/spec2agent/releases"><img src="https://img.shields.io/github/v/release/my-viggo-pod/spec2agent?include_prereleases&color=bc9bff" alt="Releases" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.13.0-18181b?logo=node.js&logoColor=white" alt="Node.js >= 22.13.0" />
  <img src="https://img.shields.io/badge/MCP-SDK%20v2-18181b" alt="MCP SDK v2" />
  <img src="https://img.shields.io/badge/offline--first-SQLite%20%2B%20FTS5-18181b" alt="Offline-First" />
</p>

<p>
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

</div>

---

## Why Spec2Agent?

API knowledge is usually fragmented across OpenAPI files, PDFs, Office docs, and backend codebases. Spec2Agent compiles all of them locally into deterministic, machine-verifiable assets:

- **Docs & Code Fusion** — Parse PDF, Office (14 formats via `@firecrawl/anydoc`), Markdown, YAML/JSON, HTML, ZIP archives, and extract AST + call graphs from TypeScript, JavaScript, Python, and Go into a unified OpenAPI 3.0.3 IR.
- **Zero-Docker Local RAG** — Index and query domain-isolated knowledge bases using Node 22's built-in `node:sqlite` + FTS5 (or optional `WeKnora-lite`), with weighted RRF retrieval, non-empty citations, recall evaluation, and a Dify-compatible `POST /retrieval` endpoint.
- **Offline Preview & Verification** — Generate self-contained, zero-CDN `preview.html` (Scalar + interactive SVG tree), lint OpenAPI specs (`@redocly/cli` or offline builtin), generate `200`/`4xx`/`5xx` deterministic mocks, and scaffold `pytest` / `schemathesis` contract suites.
- **Agent-Ready Packaging & MCP Server** — Emit `SKILL.md` (`anthropic` / `enterprise`), `mcp-server.json`, and ready-to-import configs for Claude Code, VS Code, Cursor, Codex, Dify, and GitHub, or run Spec2Agent's own 13-tool MCP v2 server (`stdio`, `http`, `sse`).
- **Predictable CLI Contract** — Every command supports `--json`, `--ndjson`, `--dry-run`, `--workdir` path sandboxing, and canonical exit codes (`0`–`9`).

## Quick Start

Requires **Node.js `>= 22.13.0`** (with built-in `node:sqlite` + FTS5). No Docker, internet access, or LLM API key is required for core workflows.

Install the universal Node.js package (macOS, Linux, Windows) from GitHub Releases — no native `.exe` or per-OS binary is required:

```bash
npm install -g https://github.com/my-viggo-pod/spec2agent/releases/download/v0.1.0/spec2agent-0.1.0.tgz
```

Or build from source:

```bash
git clone https://github.com/my-viggo-pod/spec2agent.git
cd spec2agent
npm ci && npm run build
```

Run against your OpenAPI spec or source code:

```bash
# 1. Ingest a spec into a local domain-isolated SQLite FTS5 knowledge base
./bin/spec2agent ingest --source ./website/fixtures/payments-openapi.yaml --domain api

# 2. Query with grounded citations
./bin/spec2agent kb query --q "refund idempotency" --domain api --top-k 3

# 3. Package SKILL.md + MCP manifests for Claude, Cursor, Codex & Dify
./bin/spec2agent package --input ./website/fixtures/payments-openapi.yaml --output ./out/assets --clients claude,cursor,codex,dify

# 4. Generate a zero-CDN offline HTML preview
./bin/spec2agent preview --input ./website/fixtures/payments-openapi.yaml --output ./out/preview --lang en
```

## CLI Reference

All commands support global flags: `--workdir <dir>`, `--json`, `--ndjson`, `--format text|json|ndjson`, and `--dry-run`.

| Command | Description | Key Flags |
| :--- | :--- | :--- |
| `spec2agent parse` | Parse documents, archives, or URLs into `DocumentIR`, Markdown, or OpenAPI | `--input`, `--url`, `--emit ir\|markdown\|openapi`, `--ocr auto\|force\|off`, `--output` |
| `spec2agent read-code` | Extract `ApiSpecIR`, `api.md`, `CallGraphIR`, and `mindmap.json` from source code | `--entry`, `--lang ts\|js\|python\|go\|auto`, `--emit openapi\|md\|all`, `--with-call-graph`, `--with-mindmap`, `--doc-spec` |
| `spec2agent ingest` | Idempotently index specs or docs into a domain-isolated local knowledge base | `--source`, `--domain api\|design\|intel`, `--driver local-sqlite\|weknora-lite`, `--db`, `--chunker`, `--reparse` |
| `spec2agent export-rag` | Export chunked RAG bundles (ChromaDB / JSONL) or push to target plugins | `--input`, `--output`, `--emit chroma\|jsonl\|both`, `--domain`, `--embedding-engine`, `--target-plugin` |
| `spec2agent kb sync` | Incrementally sync a domain knowledge base to a target directory by content hash | `--target`, `--domain`, `--since`, `--driver`, `--db` |
| `spec2agent kb query` | Query a domain KB using weighted RRF, planned retrieval, or BM25 fallback | `--q`, `--domain`, `--top-k`, `--retrieval rrf\|planned\|bm25-memory`, `--driver`, `--db` |
| `spec2agent kb recall-test` | Run read-only QA recall evaluation (`HitRate`, `MRR`, `NDCG@10`) with attribution | `--dataset`, `--domain`, `--top-k`, `--with-attribution`, `--driver`, `--db` |
| `spec2agent kb serve-dify` | Serve a Dify External Knowledge Base `POST /retrieval` loopback server | `--host` (`127.0.0.1`), `--port` (`3810`), `--auth-token`, `--driver`, `--db` |
| `spec2agent package` | Generate `SKILL.md`, `mcp-server.json`, `skills-batch.json` & client manifests | `--input`, `--output`, `--name`, `--template anthropic\|enterprise`, `--clients claude,vscode,cursor,codex,dify,github` |
| `spec2agent preview` | Build a self-contained zero-CDN `preview.html` (Scalar + interactive SVG tree) | `--input`, `--code-spec`, `--output`, `--renderer scalar\|basic`, `--lang en\|zh`, `--serve` |
| `spec2agent lint` | Validate OpenAPI specs via `@redocly/cli` with offline builtin fallback | `--input`, `--engine auto\|redocly\|builtin`, `--strict` |
| `spec2agent gen-mock` | Generate deterministic `200`/`4xx`/`5xx` mocks and optional local mock server | `--input`, `--output`, `--strategy default\|semantic`, `--engine builtin\|prism`, `--serve` |
| `spec2agent gen-eval` | Scaffold Python `pytest` contract tests or run `schemathesis` checks | `--input`, `--output`, `--target mock\|live`, `--base-url`, `--run-smoke`, `--gate-mode off\|smoke` |
| `spec2agent mcp` | Start Spec2Agent's built-in MCP SDK v2 server (`13` tools) | `--transport stdio\|http\|sse`, `--tool-mode individual\|dynamic`, `--host`, `--port`, `--auth-token` |
| `spec2agent describe` | Emit machine-readable JSON manifest of commands, flags, exit codes, and MCP tools | `--command <name>`, `--json` |
| `spec2agent doctor` | Diagnose Node.js runtime, optional local workers, toolchains, and env vars | `--json` |
| `spec2agent exit-codes` | Print canonical CLI exit codes (`0`–`9`) and retryability metadata | `--json` |

> `spec2agent publish` is currently reserved and returns `NOT_IMPLEMENTED` (exit code `9`). Use `export-rag --use-plugins --target-plugin static-site` for offline static exports.

## MCP Server

Spec2Agent ships with a standalone MCP v2 server (`stdio` by default, or Bearer-protected loopback `http`/`sse` on `127.0.0.1:3800`):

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

- **13 Built-in Tools**: `spec2agent_parse`, `spec2agent_read_code`, `spec2agent_export_rag`, `spec2agent_ingest`, `spec2agent_kb_sync`, `spec2agent_kb_query`, `spec2agent_kb_recall_test`, `spec2agent_gen_mock`, `spec2agent_gen_eval`, `spec2agent_preview`, `spec2agent_package`, `spec2agent_lint`, `spec2agent_doctor`.
- **Dynamic Tool Mode**: Pass `--tool-mode dynamic` to expose compact `search_tools` + `execute_tool` endpoints for smaller context windows.
- **Auth Guard**: HTTP and SSE transports require `--auth-token` or `SPEC2AGENT_MCP_TOKEN` (exits with code `8` `AUTH_REQUIRED` if omitted; rejects unauthorized calls with `401`).

## Development & Verification

```bash
npm run typecheck         # Type-check src/ and tests/
npm run typecheck:strict  # Strict unused locals/parameters check
npm run build             # Clean and compile TypeScript to dist/
npm test                  # Run full Vitest test suite
npm run check             # CI gate: typecheck + strict + build + test
npm run pack:verify       # Verify release tarball and unpacked CLI binary
```

<details>
<summary><strong>Source Layout (<code>src/</code>)</strong></summary>

| Directory | Responsibility |
| :--- | :--- |
| `src/core/` | Exit code registry (`0..9`), CLI envelope helpers, schema validation, SSRF guard, path sandbox |
| `src/ir/` | Canonical IR types and hashing (`DocumentIR`, `ApiSpecIR`, `CallGraphIR`, `ProvenanceEnvelope`) |
| `src/cli/` | CLI entrypoint, command router, and subcommand handlers (`src/cli/commands/`) |
| `src/dispatcher/` | Unified `CommandDispatcher` and execution hook orchestration |
| `src/seams/` | Opt-in plugin governance (`plugins.enabled_default = false`) and `ExecutionHook` seams |
| `src/runtime/` | Narrow-IO `SubprocessRunner` and local worker lifecycle management |
| `src/ingestion/` | Document parsers (`doc-parser/`), AST & graph extractors (`code-intel/`), connectors |
| `src/knowledge/` | Adaptive/module chunkers, embeddings, SQLite FTS5 & WeKnora-lite drivers, recall eval |
| `src/assets/` | `SKILL.md` / MCP packager (`packager/`), client manifests, embedded CLI skill catalog |
| `src/verification/` | Offline `preview.html` builder, deterministic mock server, `pytest` suite generator |
| `src/llm/` | Optional BYOK `bridge-llm` enhancement layer (silently skipped when no key is set) |
| `src/mcp/` | Self-hosted MCP v2 server (`stdio` / `http` / `sse`) and 13 tool bindings |

</details>

<details>
<summary><strong>Optional Local Workers (Python / Go / Rust)</strong></summary>

Core TypeScript workflows run out of the box on Node 22. Install optional workers under `.tools/` (gitignored) when needed:

| Script | Purpose | Output Binary / Venv |
| :--- | :--- | :--- |
| `scripts/build-doc-workers.sh` | Build Rust `pdf-inspector` | `.tools/bin/detect-pdf`, `.tools/bin/pdf2md` |
| `scripts/build-code-workers.sh` | Build Go AST extractor (Go `>= 1.21`) | `.tools/bin/go-ast-extractor` |
| `scripts/setup-markitdown-venv.sh` | Isolated Python MarkItDown venv (zero cloud OCR) | `.tools/venv-markitdown/bin/python` |
| `scripts/setup-paddleocr-venv.sh` | Isolated Python PaddleOCR venv | `.tools/paddleocr-venv/bin/python` |
| `scripts/build-weknora-lite.sh` | Build local `WeKnora-lite` (Go `>= 1.26` + CGO) | `.tools/bin/WeKnora-lite` |

</details>

<details>
<summary><strong>Environment Variables</strong></summary>

See `.env.example` for a complete template.

| Variable | Description |
| :--- | :--- |
| `MCP_TRANSPORT` / `SPEC2AGENT_MCP_TOKEN` | Default `spec2agent mcp` transport (`stdio`/`http`/`sse`) and Bearer token |
| `SPEC2AGENT_EMBEDDING_URL` | Loopback self-hosted embedding endpoint (e.g., Ollama / OpenAI-compatible) |
| `SPEC2AGENT_WEKNORA_LITE_URL` / `SPEC2AGENT_WEKNORA_LITE_BIN` / `SPEC2AGENT_PREFER_WEKNORA_LITE` | Configure or prefer local `WeKnora-lite` driver |
| `SPEC2AGENT_DIFY_KB_TOKEN` | Default Bearer token for `spec2agent kb serve-dify` |
| `SPEC2AGENT_CBM_BIN` | Override `codebase-memory-mcp` binary path |
| `SPEC2AGENT_PYTHON_BIN` / `SPEC2AGENT_GO_AST_BIN` / `SPEC2AGENT_GO_BIN` | Override Python or Go AST worker paths |
| `SPEC2AGENT_MARKITDOWN_PYTHON` / `SPEC2AGENT_OCR_CMD` / `SPEC2AGENT_ANYDOC_CMD` / `SPEC2AGENT_DETECT_PDF_BIN` / `SPEC2AGENT_PDF2MD_BIN` | Override document parser worker paths |
| `SPEC2AGENT_OPENAPI_MCP_GEN_BIN` / `SPEC2AGENT_REDOCLY_BIN` / `SPEC2AGENT_PRISM_BIN` / `SPEC2AGENT_SCHEMATHESIS_BIN` | Override optional upstream CLI tool paths |
| `SPEC2AGENT_ALLOW_LOOPBACK_FETCH` | Set to `1` to allow `parse --url` / connectors to fetch loopback HTTP (blocked by default for SSRF safety) |
| `SPEC2AGENT_ALLOW_LOOPBACK_PUSH` / `SPEC2AGENT_TARGET_TOKEN` | Allow Dify/RAGFlow push plugins to target loopback HTTP; fallback token for `--target-token` |
| `SPEC2AGENT_DEFAULT_BASE_URL` / `SPEC2AGENT_TARGET_BASE_URL` / `SPEC2AGENT_BASE_URL` / `SPEC2AGENT_TARGET` | Default target base URLs and `pytest` contract evaluation mode (`mock`/`live`) |
| `SPEC2AGENT_SPEC_ROOT` | Override sibling `api-forge-spec` OpenSpec repository path |

</details>

## Interactive Playground & Docs

- **Public Website & CLI Playground**: Vite + TailwindCSS source-of-truth site in [`website/`](./website/) with real `bin/spec2agent` captured outputs (`website/scripts/sync-repo-truth.mjs`) and Playwright E2E tests (`website/e2e/website.spec.mjs`).
- **Offline Fusion Docs CI**: Trigger `.github/workflows/publish-fusion-docs.yml` (`workflow_dispatch`) to build and publish zero-CDN API docs to GitHub Pages.
- **OpenSpec**: Validate linked specs with `openspec doctor && openspec validate --all --strict`.

## License

[MIT](./LICENSE)
