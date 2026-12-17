import type { NdjsonRecord } from "../../core/envelope.js";
import { ExitCodeRegistry, type ExitCodeEntry } from "../../core/exit-codes.js";
import type {
  CommandDefinition,
  CommandDispatcher,
  CommandHandlerResult,
} from "../../dispatcher/command-dispatcher.js";

/**
 * 渲染适合终端阅读的退出码对照表（接收经 transformOutput 变换后的数据）
 */
export function renderExitCodesTable(entries: readonly ExitCodeEntry[]): string {
  const header = "CODE  NAME                RETRYABLE  RISK    DESCRIPTION";
  const divider =
    "----  ------------------  ---------  ------  --------------------------------------------------";
  const rows = entries.map((entry) => {
    const retryText = entry.retryable === null ? "null" : String(entry.retryable);
    return `${String(entry.exitCode).padEnd(4)}  ${entry.code.padEnd(18)}  ${retryText.padEnd(9)}  ${entry.risk.padEnd(6)}  ${entry.description}`;
  });
  return [header, divider, ...rows].join("\n");
}

/**
 * exit-codes 子命令定义：离线输出规范化 0..9 退出码注册表
 */
export const exitCodesCommand: CommandDefinition = {
  name: "exit-codes",
  description: "List canonical CLI exit codes (0..9) and retry semantics",
  implemented: true,
  mutatingOrIo: false,
  handler(): CommandHandlerResult<readonly ExitCodeEntry[]> {
    const entries = ExitCodeRegistry.list();
    return {
      data: entries,
      textRenderer: (data) => renderExitCodesTable(data),
      ndjsonRenderer: (data): NdjsonRecord[] => [
        ...data.map((entry) => ({
          type: "item" as const,
          ...entry,
        })),
        {
          type: "summary" as const,
          count: data.length,
        },
      ],
    };
  },
};

export function registerExitCodesCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(exitCodesCommand);
}
