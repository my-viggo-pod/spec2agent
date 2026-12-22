/**
 * Spec2Agent 核心 13 项业务 CLI Skill / Self-MCP Tool 单一真值元数据目录（零运行时依赖）
 */
export interface EmbeddedCliSkillDescriptor {
  readonly id: string;
  readonly cliCommand: string;
  readonly mcpToolName: string;
  readonly description: string;
}

export const CORE_CLI_TOOL_CATALOG: readonly EmbeddedCliSkillDescriptor[] = [
  {
    id: "spec2agent-parse",
    cliCommand: "parse",
    mcpToolName: "spec2agent_parse",
    description:
      "Parse documents (PDF, Office, Markdown, HTML, XML, ZIP, media, URLs) into DocumentIR/Markdown/OpenAPI",
  },
  {
    id: "spec2agent-read-code",
    cliCommand: "read-code",
    mcpToolName: "spec2agent_read_code",
    description:
      "Extract ApiSpecIR, api.md, CallGraphIR, and mindmap from TS/JS/Python/Go or graph-fallback codebases",
  },
  {
    id: "spec2agent-export-rag",
    cliCommand: "export-rag",
    mcpToolName: "spec2agent_export_rag",
    description:
      "Chunk and export API/document artifacts into ChromaDB and/or JSONL RAG bundles offline",
  },
  {
    id: "spec2agent-ingest",
    cliCommand: "ingest",
    mcpToolName: "spec2agent_ingest",
    description:
      "Ingest API specs, docs, or code artifacts into a domain-isolated local knowledge base with incremental deduplication",
  },
  {
    id: "spec2agent-kb-query",
    cliCommand: "kb query",
    mcpToolName: "spec2agent_kb_query",
    description:
      "Query a domain-isolated local knowledge base using weighted RRF, planned retrieval, or in-memory BM25 fallback",
  },
  {
    id: "spec2agent-kb-sync",
    cliCommand: "kb sync",
    mcpToolName: "spec2agent_kb_sync",
    description:
      "Synchronize domain knowledge base increments to a local directory with cursor tracking",
  },
  {
    id: "spec2agent-kb-recall-test",
    cliCommand: "kb recall-test",
    mcpToolName: "spec2agent_kb_recall_test",
    description:
      "Evaluate knowledge base recall quality (HitRate, MRR, NDCG@10) with OHR-Bench cascade attribution",
  },
  {
    id: "spec2agent-gen-mock",
    cliCommand: "gen-mock",
    mcpToolName: "spec2agent_gen_mock",
    description:
      "Generate deterministic 200/4xx/5xx mock suites per OpenAPI endpoint (default or semantic strategy)",
  },
  {
    id: "spec2agent-gen-eval",
    cliCommand: "gen-eval",
    mcpToolName: "spec2agent_gen_eval",
    description:
      "Generate Python pytest contract suites and optionally execute local smoke verification loop",
  },
  {
    id: "spec2agent-preview",
    cliCommand: "preview",
    mcpToolName: "spec2agent_preview",
    description:
      "Build a single self-contained offline HTML preview document for an OpenAPI spec",
  },
  {
    id: "spec2agent-package",
    cliCommand: "package",
    mcpToolName: "spec2agent_package",
    description:
      "Package target OpenAPI 3.0.3 into SKILL.md, mcp-server.json, skills-batch.json, executable MCP servers, and Tier-1 client manifests offline",
  },
  {
    id: "spec2agent-lint",
    cliCommand: "lint",
    mcpToolName: "spec2agent_lint",
    description:
      "Validate OpenAPI specifications via @redocly/cli with deterministic offline builtin fallback",
  },
  {
    id: "spec2agent-doctor",
    cliCommand: "doctor",
    mcpToolName: "spec2agent_doctor",
    description:
      "Diagnose local Node.js runtime, bundled native workers, Python/Go toolchains, and optional env configuration offline",
  },
];

export const CORE_CLI_TOOL_BY_MCP_NAME: ReadonlyMap<string, EmbeddedCliSkillDescriptor> = new Map(
  CORE_CLI_TOOL_CATALOG.map((item) => [item.mcpToolName, item]),
);
