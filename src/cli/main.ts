import { AsyncLocalStorage } from "node:async_hooks";
import { format as formatArgs } from "node:util";
import { EnvelopeFormatter, type OutputStreams } from "../core/envelope.js";
import { CommandDispatcher } from "../dispatcher/command-dispatcher.js";
import { registerDescribeCommand } from "./commands/describe-cmd.js";
import { registerDoctorCommand } from "./commands/doctor-cmd.js";
import { registerExitCodesCommand } from "./commands/exit-codes-cmd.js";
import { registerExportRagCommand } from "./commands/export-rag-cmd.js";
import { registerGenEvalCommand } from "./commands/gen-eval-cmd.js";
import { registerGenMockCommand } from "./commands/gen-mock-cmd.js";
import { registerLintCommand } from "./commands/lint-cmd.js";
import { registerIngestCommand } from "./commands/ingest-cmd.js";
import { registerKbQueryCommand } from "./commands/kb-query-cmd.js";
import { registerKbRecallTestCommand } from "./commands/kb-recall-test-cmd.js";
import { registerKbServeDifyCommand } from "./commands/kb-serve-dify-cmd.js";
import { registerKbSyncCommand } from "./commands/kb-sync-cmd.js";
import { registerMcpCommand } from "./commands/mcp-cmd.js";
import { registerPackageCommand } from "./commands/package-cmd.js";
import { registerParseCommand } from "./commands/parse-cmd.js";
import { registerPreviewCommand } from "./commands/preview-cmd.js";
import { registerReadCodeCommand } from "./commands/read-code-cmd.js";

type WritableStreamLike = Pick<NodeJS.WriteStream, "write">;

const stderrContext = new AsyncLocalStorage<WritableStreamLike>();
let consolePatchRefCount = 0;
let originalConsoleMethods:
  | {
      log: typeof console.log;
      info: typeof console.info;
      warn: typeof console.warn;
    }
  | undefined;

function writeToActiveStderr(args: unknown[]): void {
  const target = stderrContext.getStore() ?? process.stderr;
  target.write(`${formatArgs(...args)}\n`);
}

function retainConsoleRedirection(): void {
  if (consolePatchRefCount === 0) {
    originalConsoleMethods = {
      log: console.log,
      info: console.info,
      warn: console.warn,
    };
    console.log = (...args: unknown[]) => writeToActiveStderr(args);
    console.info = (...args: unknown[]) => writeToActiveStderr(args);
    console.warn = (...args: unknown[]) => writeToActiveStderr(args);
  }
  consolePatchRefCount += 1;
}

function releaseConsoleRedirection(): void {
  consolePatchRefCount = Math.max(0, consolePatchRefCount - 1);
  if (consolePatchRefCount === 0 && originalConsoleMethods) {
    console.log = originalConsoleMethods.log;
    console.info = originalConsoleMethods.info;
    console.warn = originalConsoleMethods.warn;
    originalConsoleMethods = undefined;
  }
}

/**
 * 构建已挂载基础命令的默认 CommandDispatcher 实例
 */
export function createDefaultDispatcher(streams?: OutputStreams): CommandDispatcher {
  const formatter = new EnvelopeFormatter(streams);
  const dispatcher = new CommandDispatcher({ formatter });
  registerDescribeCommand(dispatcher);
  registerDoctorCommand(dispatcher);
  registerExitCodesCommand(dispatcher);
  registerParseCommand(dispatcher);
  registerReadCodeCommand(dispatcher);
  registerExportRagCommand(dispatcher);
  registerIngestCommand(dispatcher);
  registerKbSyncCommand(dispatcher);
  registerKbQueryCommand(dispatcher);
  registerKbRecallTestCommand(dispatcher);
  registerKbServeDifyCommand(dispatcher);
  registerPackageCommand(dispatcher);
  registerPreviewCommand(dispatcher);
  registerLintCommand(dispatcher);
  registerGenMockCommand(dispatcher);
  registerGenEvalCommand(dispatcher);
  registerMcpCommand(dispatcher);
  return dispatcher;
}

/**
 * CLI 主运行入口：基于 AsyncLocalStorage 与引用计数实现并发安全的 console -> stderr 隔离
 */
export async function runCli(
  argv: string[],
  streams?: OutputStreams,
): Promise<number> {
  const dispatcher = createDefaultDispatcher(streams);
  const targetStderr = streams?.stderr ?? process.stderr;

  retainConsoleRedirection();
  try {
    return await stderrContext.run(targetStderr, async () => {
      const outcome = await dispatcher.dispatch(argv);
      return outcome.exitCode;
    });
  } finally {
    releaseConsoleRedirection();
  }
}
