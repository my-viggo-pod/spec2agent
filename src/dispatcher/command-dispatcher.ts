import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  EnvelopeFormatter,
  type NdjsonRecord,
  type OutputFormat,
} from "../core/envelope.js";
import { WireError } from "../core/exit-codes.js";
import { assertWithinWorkdir } from "../core/workdir-guard.js";
import {
  NoopExecutionHook,
  type ExecutionHook,
  type HookContext,
  type HookResult,
} from "../seams/execution-hooks.js";
import {
  extractPathFlagValues,
  inferFormatHint,
  parseGlobalFlags,
  redactArgv,
  type ParsedGlobalFlags,
} from "./flag-parser.js";
import { RESERVED_STUB_COMMANDS } from "./stub-commands.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandHandlerResult,
  DispatcherOptions,
  DispatchOutcome,
} from "./types.js";

export { parseGlobalFlags, type ParsedGlobalFlags, assertWithinWorkdir };
export type {
  CommandContext,
  CommandDefinition,
  CommandHandlerResult,
  DispatcherOptions,
  DispatchOutcome,
};

/**
 * 中央命令分发器：负责命令注册路由、workdir 预检、--dry-run 拦截、Hook 编排与 Wire 信封输出
 */
export class CommandDispatcher {
  private readonly commands = new Map<string, CommandDefinition>();
  private readonly hooks: ExecutionHook[];
  private readonly strictAudit: boolean;
  private readonly onHookError?: (hookName: string, err: unknown) => void;
  private readonly formatter: EnvelopeFormatter;
  private readonly now: () => number;
  private readonly traceIdGenerator: () => string;

  public constructor(options: DispatcherOptions = {}) {
    this.formatter = options.formatter ?? new EnvelopeFormatter();
    this.now = options.now ?? (() => Date.now());
    this.traceIdGenerator = options.traceIdGenerator ?? (() => randomUUID());
    this.hooks =
      options.hooks && options.hooks.length > 0
        ? [...options.hooks]
        : [NoopExecutionHook];
    this.strictAudit = options.strictAudit ?? false;
    if (options.onHookError !== undefined) {
      this.onHookError = options.onHookError;
    }

    for (const stub of RESERVED_STUB_COMMANDS) {
      this.register(stub);
    }
  }

  /** 注册或覆盖命令定义 */
  public register(definition: CommandDefinition): void {
    this.commands.set(definition.name, definition);
  }

  /** 挂载生命周期 Hook（自动按 priority 升序排序执行） */
  public registerHook(hook: ExecutionHook): void {
    this.hooks.push(hook);
  }

  /** 列出当前所有已注册命令 */
  public listCommands(): readonly CommandDefinition[] {
    return [...this.commands.values()];
  }

  /**
   * 派生独立输出流的只读副本：完整保留已注册命令、ExecutionHook、strictAudit、onHookError 与时钟/Trace 注入
   */
  public forkWithFormatter(formatter: EnvelopeFormatter): CommandDispatcher {
    const forked = new CommandDispatcher({
      formatter,
      now: this.now,
      traceIdGenerator: this.traceIdGenerator,
      hooks: [...this.hooks],
      strictAudit: this.strictAudit,
      ...(this.onHookError !== undefined ? { onHookError: this.onHookError } : {}),
    });
    for (const cmd of this.commands.values()) {
      forked.register(cmd);
    }
    return forked;
  }

  /** 解析并路由执行单次 CLI 调用 */
  public async dispatch(argv: readonly string[]): Promise<DispatchOutcome> {
    const startMs = this.now();
    const traceId = this.traceIdGenerator();
    let format: OutputFormat = inferFormatHint(argv);
    let commandName: string | undefined;
    const safeArgv = redactArgv(argv);
    const retryArgv = ["spec2agent", ...safeArgv];

    let hookContext: HookContext = {
      command: "",
      argv: safeArgv,
      rawArgv: safeArgv,
      format,
      dryRun: false,
      traceId,
    };
    let finalOutcome: DispatchOutcome | undefined;
    let afterHandled = false;

    const sortedHooks = [...this.hooks].sort(
      (a, b) => (a.priority ?? 100) - (b.priority ?? 100),
    );

    try {
      const parsed = parseGlobalFlags(argv);
      format = parsed.format;

      const { definition, subArgv } = this.resolveCommand(parsed.restArgv);
      commandName = definition.name;
      hookContext = {
        command: definition.name,
        argv: redactArgv(subArgv),
        rawArgv: safeArgv,
        format,
        dryRun: parsed.dryRun,
        ...(parsed.workdir !== undefined ? { workdir: parsed.workdir } : {}),
        traceId,
      };

      // 在任何业务逻辑或 --dry-run 前置校验路径边界
      if (parsed.workdir !== undefined) {
        const pathArgs = extractPathFlagValues(subArgv);
        for (const candidate of pathArgs) {
          assertWithinWorkdir(parsed.workdir, candidate);
        }
      }

      for (const hook of sortedHooks) {
        await hook.beforeExecute?.(hookContext);
      }

      let resultPayload: CommandHandlerResult;

      if (parsed.dryRun) {
        const plan = {
          dryRun: true,
          command: definition.name,
          implemented: definition.implemented,
          ...(definition.wave !== undefined ? { wave: definition.wave } : {}),
          ...(parsed.workdir !== undefined ? { workdir: parsed.workdir } : {}),
          args: redactArgv(subArgv),
          plannedAction: definition.implemented
            ? `Execute '${definition.name}' without side effects`
            : `Reserved command '${definition.name}' (${definition.wave ?? "future wave"})`,
        };
        resultPayload = {
          data: plan,
          textRenderer: (d) => {
            const typed = d as typeof plan;
            return `[dry-run] command=${typed.command} implemented=${typed.implemented} action=${typed.plannedAction}`;
          },
        };
      } else {
        if (!definition.implemented || !definition.handler) {
          throw new WireError(
            "NOT_IMPLEMENTED",
            `Command '${definition.name}' is not implemented yet${definition.wave ? ` (scheduled for ${definition.wave})` : ""}`,
            {
              hint: `Use 'spec2agent ${definition.name} --dry-run --json' to inspect planned parameters`,
            },
          );
        }

        const emitStage =
          format === "ndjson"
            ? (event: Parameters<NonNullable<CommandContext["emitStage"]>>[0]) => {
                this.formatter.emitStage(format, {
                  type: "stage",
                  command: definition.name,
                  stage: event.stage,
                  status: event.status,
                  ...(event.duration_ms !== undefined
                    ? { duration_ms: Math.max(0, Math.round(event.duration_ms)) }
                    : {}),
                  ...(event.diagnostic_code !== undefined
                    ? { diagnostic_code: event.diagnostic_code }
                    : {}),
                  ...(event.detail !== undefined ? { detail: event.detail } : {}),
                  timestamp: new Date(this.now()).toISOString(),
                });
              }
            : undefined;

        const ctx: CommandContext = {
          command: definition.name,
          argv: subArgv,
          rawArgv: argv,
          format,
          dryRun: parsed.dryRun,
          ...(parsed.workdir !== undefined ? { workdir: parsed.workdir } : {}),
          traceId,
          assertPathWithinWorkdir: (targetPath: string) => {
            if (parsed.workdir === undefined) {
              return path.resolve(targetPath);
            }
            return assertWithinWorkdir(parsed.workdir, targetPath);
          },
          ...(emitStage !== undefined ? { emitStage } : {}),
        };

        resultPayload = await definition.handler(ctx);
      }

      // 仅成功路径执行 transformOutput，并同步覆盖 text / json / ndjson 渲染源
      let transformedData = resultPayload.data;
      for (const hook of sortedHooks) {
        if (hook.transformOutput) {
          transformedData = await hook.transformOutput(transformedData, hookContext);
        }
      }

      let effectiveNdjsonRecords = resultPayload.ndjsonRecords;
      if (resultPayload.ndjsonRenderer) {
        effectiveNdjsonRecords = resultPayload.ndjsonRenderer(transformedData);
      } else if (effectiveNdjsonRecords) {
        const mappedRecords: NdjsonRecord[] = [];
        for (const rec of effectiveNdjsonRecords) {
          let currentRec: NdjsonRecord = rec;
          for (const hook of sortedHooks) {
            if (hook.transformOutput) {
              currentRec = await hook.transformOutput(currentRec, hookContext);
            }
          }
          mappedRecords.push(currentRec);
        }
        effectiveNdjsonRecords = mappedRecords;
      }

      const durationMs = Math.max(0, this.now() - startMs);

      // 严格审计模式：在向 stdout 写成功载荷之前完成 afterExecute，失败时走 stderr ErrorEnvelope
      if (this.strictAudit) {
        afterHandled = true;
        const hookErrors = await this.runAfterHooks(sortedHooks, hookContext, {
          exitCode: 0,
          durationMs,
          data: transformedData,
        });
        if (hookErrors.length > 0) {
          throw WireError.fromUnknown(hookErrors[0], retryArgv);
        }
      }

      if (!resultPayload.silent) {
        this.formatter.emitSuccess({
          format,
          command: definition.name,
          data: transformedData,
          durationMs,
          traceId,
          textRenderer: resultPayload.textRenderer,
          ndjsonRecords: effectiveNdjsonRecords,
        });
      }

      finalOutcome = {
        exitCode: 0,
        command: definition.name,
        format,
        traceId,
        durationMs,
        data: transformedData,
      };
      return finalOutcome;
    } catch (err) {
      const wireError = WireError.fromUnknown(err, retryArgv);
      const durationMs = Math.max(0, this.now() - startMs);
      this.formatter.emitError({
        format,
        error: wireError,
        retryArgv,
      });
      finalOutcome = {
        exitCode: wireError.exitCode,
        ...(commandName !== undefined ? { command: commandName } : {}),
        format,
        traceId,
        durationMs,
        error: wireError,
      };
      return finalOutcome;
    } finally {
      if (!afterHandled && finalOutcome !== undefined) {
        const hookResult: HookResult = {
          exitCode: finalOutcome.exitCode,
          durationMs: finalOutcome.durationMs,
          ...(finalOutcome.data !== undefined ? { data: finalOutcome.data } : {}),
          ...(finalOutcome.error !== undefined ? { error: finalOutcome.error } : {}),
        };
        await this.runAfterHooks(sortedHooks, hookContext, hookResult);
      }
    }
  }

  private async runAfterHooks(
    sortedHooks: readonly ExecutionHook[],
    hookContext: HookContext,
    hookResult: HookResult,
  ): Promise<unknown[]> {
    const errors: unknown[] = [];
    for (const hook of sortedHooks) {
      if (!hook.afterExecute) continue;
      try {
        await hook.afterExecute(hookContext, hookResult);
      } catch (err) {
        errors.push(err);
        this.onHookError?.(hook.name, err);
      }
    }
    return errors;
  }

  private resolveCommand(restArgv: readonly string[]): {
    definition: CommandDefinition;
    subArgv: readonly string[];
  } {
    const positionals: Array<{ token: string; index: number }> = [];
    for (let i = 0; i < restArgv.length; i += 1) {
      const token = restArgv[i]!;
      if (!token.startsWith("-")) {
        positionals.push({ token, index: i });
        if (positionals.length === 2) break;
      } else {
        break;
      }
    }

    if (positionals.length === 0) {
      throw new WireError("INVALID_ARGUMENT", "Missing command name", {
        hint: `Available commands: ${[...this.commands.keys()].join(", ")}`,
      });
    }

    if (positionals.length >= 2) {
      const twoWord = `${positionals[0]!.token} ${positionals[1]!.token}`;
      const matchTwo = this.commands.get(twoWord);
      if (matchTwo) {
        const subArgv = restArgv.slice(positionals[1]!.index + 1);
        return { definition: matchTwo, subArgv };
      }
    }

    const oneWord = positionals[0]!.token;
    const matchOne = this.commands.get(oneWord);
    if (matchOne) {
      const subArgv = restArgv.slice(positionals[0]!.index + 1);
      return { definition: matchOne, subArgv };
    }

    const multiWordPrefixes = new Set<string>(
      [...this.commands.keys()]
        .filter((k) => k.includes(" "))
        .map((k) => k.split(" ")[0]!),
    );

    const candidateName =
      positionals.length >= 2 && multiWordPrefixes.has(oneWord)
        ? `${positionals[0]!.token} ${positionals[1]!.token}`
        : oneWord;

    throw new WireError("INVALID_ARGUMENT", `Unknown command '${candidateName}'`, {
      hint: `Available commands: ${[...this.commands.keys()].join(", ")}`,
    });
  }
}
