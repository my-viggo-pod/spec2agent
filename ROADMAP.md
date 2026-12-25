# Spec2Agent Roadmap

This roadmap reflects the current state of the `spec2agent` repository (`v0.1.0`) and planned follow-up work. For OpenSpec change governance and contract details, see `openspec/config.yaml` and the external OpenSpec store (configured via `SPEC2AGENT_SPEC_ROOT`).

## Shipped in `v0.1.0`

- **17 Implemented CLI Commands** (`src/cli/commands/`) with unified `--json` / `--ndjson` / `--dry-run` / `--workdir` sandbox and canonical exit codes (`0`–`9`):
  `parse`, `read-code`, `ingest`, `export-rag`, `kb sync`, `kb query`, `kb recall-test`, `kb serve-dify`, `package`, `preview`, `lint`, `gen-mock`, `gen-eval`, `mcp`, `describe`, `doctor`, `exit-codes`.
- **Standalone MCP SDK v2 Server (`13` Tools)** (`src/mcp/tool-registry.ts`):
  `stdio` default plus Bearer-authenticated loopback `http` / `sse` transports, with `individual` and compact `dynamic` tool modes.
- **Multi-Format Docs & Code Intelligence**:
  - **39 file extensions** registered in `src/ingestion/doc-parser/registry.ts` (OpenAPI/Swagger, PDF, Office/OpenDocument, Markdown, YAML/JSON/XML/CSV, HTML, EPUB, Jupyter `.ipynb`, images/audio metadata, ZIP archives) with optional `@firecrawl/anydoc` and isolated local workers.
  - **TypeScript / JavaScript / Python / Go** AST extraction, `ApiSpecIR`, `CallGraphIR`, and `mindmap.json` generation (`read-code`).
- **Local Zero-Docker RAG Knowledge Base**:
  Node `>= 22.13.0` built-in `node:sqlite` + FTS5 (optional `WeKnora-lite` driver), domain isolation (`api` / `design` / `intel`), weighted RRF retrieval with mandatory citations, QA recall evaluation (`HitRate`, `MRR`, `NDCG@10`), incremental `kb sync`, and Dify-compatible `POST /retrieval` loopback server.
- **Offline Preview & Verification**:
  Self-contained zero-CDN `preview.html` (Scalar UI + interactive SVG call graph and drift view), OpenAPI linting (`@redocly/cli` or offline builtin), deterministic `200`/`4xx`/`5xx` mock generation/server, and Python `pytest` / `schemathesis` contract test scaffolding.
- **6 Tier-1 AI Client Manifests**:
  `SKILL.md` (`anthropic` / `enterprise`), `mcp-server.json`, `skills-batch.json`, and configs for **Claude Code, VS Code, Cursor, Codex, Dify, and GitHub**.
- **MIT Licensed & Tagged Release (`v0.1.0`)**: Published under [MIT License](./LICENSE) with signed tarball, `cli-manifest.json`, and `SHA256SUMS.txt` via `.github/workflows/release.yml`.
- **Source-of-Truth Website Build** (`website/scripts/sync-repo-truth.mjs`):
  Vite + TailwindCSS pipeline that scans repository source files and runs real `bin/spec2agent` fixtures during build to generate `site-truth.json`, `captured-cli-outputs.json`, `hero-outputs.json`, `ir-outputs.json`, and `public/llms.txt`.

## Planned

- **Release & Distribution (`v0.1.0`)**:
  - Decide whether to publish publicly to npm (currently `package.json` has `"private": true`).
- **`spec2agent publish` Command (Optional Wave O1/O2)**:
  - Currently registered as a reserved stub returning `NOT_IMPLEMENTED` (exit code `9`, `src/dispatcher/stub-commands.ts`).
  - Scope: publish signed API asset bundles.
- **Optional Native / Local Worker Distribution**:
  - Streamline setup or prebuilt distribution for optional Rust/Go/Python workers (`pdf-inspector`, `go-ast-extractor`, `WeKnora-lite`, MarkItDown, PaddleOCR) currently built locally via `npm run workers:setup`.
- **`StructuredConfigLogParserStrategy` Default Registration**:
  - Exported in `src/index.ts` and covered by integration tests; decide whether to register it in `src/ingestion/doc-parser/registry.ts` by default or keep it as an opt-in extension strategy.
