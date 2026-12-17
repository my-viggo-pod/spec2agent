import type { CommandDefinition } from "./command-dispatcher.js";

/**
 * 后续 Wave 保留子命令占位清单（在各自 Wave 落地前返回 NOT_IMPLEMENTED / 9）
 */
export const RESERVED_STUB_COMMANDS: readonly Omit<CommandDefinition, "handler">[] = [
  {
    name: "parse",
    description: "Parse documents into canonical DocumentIR",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 1 (C04)",
  },
  {
    name: "read-code",
    description: "Analyze codebase and extract CallGraphIR / ApiSpecIR",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 1 (C05)",
  },
  {
    name: "export-rag",
    description: "Export chunked RAG index artifacts",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 1 (C06)",
  },
  {
    name: "ingest",
    description: "Ingest parsed artifacts into local knowledge base",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 1 (C06)",
  },
  {
    name: "kb sync",
    description: "Synchronize sources into the local knowledge base",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 1 (C06)",
  },
  {
    name: "kb query",
    description: "Query the local knowledge base",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 2 (C08)",
  },
  {
    name: "kb eval",
    description: "Evaluate knowledge base retrieval recall",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 2 (C09)",
  },
  {
    name: "package",
    description: "Generate Skill and MCP tool bundles",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 1 (C07)",
  },
  {
    name: "preview",
    description: "Preview generated API artifacts locally",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 2 (C12)",
  },
  {
    name: "mock",
    description: "Run local mock server against ApiSpecIR",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 2 (C12)",
  },
  {
    name: "eval",
    description: "Execute verification suite against API artifacts",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 2 (C12)",
  },
  {
    name: "mcp",
    description: "Start ApiForge local MCP server",
    implemented: false,
    mutatingOrIo: true,
    wave: "Wave 2 (C13)",
  },
];
