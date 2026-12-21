/**
 * ApiForge 核心 13 项业务 CLI Skill / Self-MCP Tool 单一真值元数据目录（零运行时依赖）
 */
export interface EmbeddedCliSkillDescriptor {
  readonly id: string;
  readonly cliCommand: string;
  readonly mcpToolName: string;
  readonly description: string;
}

export const CORE_CLI_TOOL_CATALOG: readonly EmbeddedCliSkillDescriptor[] = [
  {
    id: "apiforge-parse",
    cliCommand: "parse",
    mcpToolName: "apiforge_parse",
    description:
      "Parse documents (PDF, Office, Markdown, HTML, XML, ZIP, media, URLs) into DocumentIR/Markdown/OpenAPI",
  },
  {
    id: "apiforge-read-code",
    cliCommand: "read-code",
    mcpToolName: "apiforge_read_code",
    description:
      "Extract ApiSpecIR, api.md, CallGraphIR, and mindmap from TS/JS/Python/Go or graph-fallback codebases",
  },
  {
    id: "apiforge-export-rag",
    cliCommand: "export-rag",
    mcpToolName: "apiforge_export_rag",
    description:
      "Chunk and export API/document artifacts into ChromaDB and/or JSONL RAG bundles offline",
  },
  {
    id: "apiforge-ingest",
    cliCommand: "ingest",
    mcpToolName: "apiforge_ingest",
    description:
      "Ingest API specs, docs, or code artifacts into a domain-isolated local knowledge base with incremental deduplication",
  },
  {
    id: "apiforge-kb-query",
    cliCommand: "kb query",
    mcpToolName: "apiforge_kb_query",
    description:
      "Query a domain-isolated local knowledge base using weighted RRF, planned retrieval, or in-memory BM25 fallback",
  },
  {
    id: "apiforge-kb-sync",
    cliCommand: "kb sync",
    mcpToolName: "apiforge_kb_sync",
    description:
      "Synchronize domain knowledge base increments to a local directory with cursor tracking",
  },
  {
    id: "apiforge-kb-recall-test",
    cliCommand: "kb recall-test",
    mcpToolName: "apiforge_kb_recall_test",
    description:
      "Evaluate knowledge base recall quality (HitRate, MRR, NDCG@10) with OHR-Bench cascade attribution",
  },
  {
    id: "apiforge-gen-mock",
    cliCommand: "gen-mock",
    mcpToolName: "apiforge_gen_mock",
    description:
      "Generate deterministic 200/4xx/5xx mock suites per OpenAPI endpoint (default or semantic strategy)",
  },
  {
    id: "apiforge-gen-eval",
    cliCommand: "gen-eval",
    mcpToolName: "apiforge_gen_eval",
    description:
      "Generate Python pytest contract suites and optionally execute local smoke verification loop",
  },
  {
    id: "apiforge-preview",
    cliCommand: "preview",
    mcpToolName: "apiforge_preview",
    description:
      "Build a single self-contained offline HTML preview document for an OpenAPI spec",
  },
  {
    id: "apiforge-package",
    cliCommand: "package",
    mcpToolName: "apiforge_package",
    description:
      "Package target OpenAPI 3.0.3 into SKILL.md, mcp-server.json, skills-batch.json, executable MCP servers, and Tier-1 client manifests offline",
  },
  {
    id: "apiforge-lint",
    cliCommand: "lint",
    mcpToolName: "apiforge_lint",
    description:
      "Validate OpenAPI specifications via @redocly/cli with deterministic offline builtin fallback",
  },
  {
    id: "apiforge-doctor",
    cliCommand: "doctor",
    mcpToolName: "apiforge_doctor",
    description:
      "Diagnose local Node.js runtime, bundled native workers, Python/Go toolchains, and optional env configuration offline",
  },
];

export const CORE_CLI_TOOL_BY_MCP_NAME: ReadonlyMap<string, EmbeddedCliSkillDescriptor> = new Map(
  CORE_CLI_TOOL_CATALOG.map((item) => [item.mcpToolName, item]),
);
