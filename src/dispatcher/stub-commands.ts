import type { CommandDefinition } from "./command-dispatcher.js";

/**
 * 后续 Wave 保留子命令占位清单（在各自 Wave 落地前返回 NOT_IMPLEMENTED / 9）
 */
export const RESERVED_STUB_COMMANDS: readonly Omit<CommandDefinition, "handler">[] = [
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
