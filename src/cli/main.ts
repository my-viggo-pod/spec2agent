import { EnvelopeFormatter, type OutputStreams } from "./envelope.js";
import { CommandDispatcher } from "../dispatcher/command-dispatcher.js";
import { registerExitCodesCommand } from "./commands/exit-codes-cmd.js";

/**
 * 构建已挂载基础命令的默认 CommandDispatcher 实例
 */
export function createDefaultDispatcher(streams?: OutputStreams): CommandDispatcher {
  const formatter = new EnvelopeFormatter(streams);
  const dispatcher = new CommandDispatcher({ formatter });
  registerExitCodesCommand(dispatcher);
  return dispatcher;
}

/**
 * CLI 主运行入口：隔离第三方 console.log 以防污染 stdout JSON 流
 */
export async function runCli(
  argv: string[],
  streams?: OutputStreams,
): Promise<number> {
  const dispatcher = createDefaultDispatcher(streams);

  // 保存并接管 console.log / info / warn，使其转向 stderr（避免第三方警告破坏 stdout）
  const targetStderr = streams?.stderr ?? process.stderr;
  const origLog = console.log;
  const origInfo = console.info;
  const origWarn = console.warn;

  const forwardToStderr = (...args: unknown[]) => {
    const formatted = args.map((item) =>
      typeof item === "string" ? item : JSON.stringify(item),
    );
    targetStderr.write(`${formatted.join(" ")}\n`);
  };

  console.log = forwardToStderr;
  console.info = forwardToStderr;
  console.warn = forwardToStderr;

  try {
    const outcome = await dispatcher.dispatch(argv);
    return outcome.exitCode;
  } finally {
    console.log = origLog;
    console.info = origInfo;
    console.warn = origWarn;
  }
}
