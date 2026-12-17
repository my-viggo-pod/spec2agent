import type { CommandDefinition } from "./types.js";

/**
 * 后续 Optional Wave 保留子命令占位清单（核心 Wave 0-2 命令已 100% 落地）
 */
export const RESERVED_STUB_COMMANDS: readonly Omit<CommandDefinition, "handler">[] = [
  {
    name: "publish",
    description: "Publish signed API asset bundle (Optional Wave O1/O2)",
    implemented: false,
    mutatingOrIo: true,
    wave: "Optional Wave O1/O2",
  },
];
