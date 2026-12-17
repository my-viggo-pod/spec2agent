import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  EnvelopeFormatter,
  type NdjsonRecord,
  type OutputFormat,
} from "../cli/envelope.js";
import { WireError } from "../cli/exit-codes.js";
import {
  NoopExecutionHook,
  type ExecutionHook,
  type HookContext,
  type HookResult,
} from "../seams/execution-hooks.js";

export interface ParsedGlobalFlags {
  readonly format: OutputFormat;
  readonly dryRun: boolean;
  readonly workdir?: string;
  readonly restArgv: readonly string[];
}

export interface CommandHandlerResult<T = unknown> {
  readonly data: T;
  readonly textRenderer?: (data: T) => string;
  readonly ndjsonRecords?: readonly NdjsonRecord[];
}

export interface CommandContext {
  readonly command: string;
  readonly argv: readonly string[];
  readonly rawArgv: readonly string[];
  readonly format: OutputFormat;
  readonly dryRun: boolean;
  readonly workdir?: string;
  readonly traceId: string;
  readonly assertPathWithinWorkdir: (targetPath: string) => string;
}

export interface CommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly implemented: boolean;
  readonly mutatingOrIo: boolean;
  readonly wave?: string;
  readonly handler?: (
    ctx: CommandContext,
  ) => Promise<CommandHandlerResult> | CommandHandlerResult;
}

export interface DispatcherOptions {
  readonly formatter?: EnvelopeFormatter;
  readonly now?: () => number;
  readonly traceIdGenerator?: () => string;
  readonly hooks?: readonly ExecutionHook[];
  readonly strictAudit?: boolean;
}

export interface DispatchOutcome {
  readonly exitCode: number;
  readonly command?: string;
  readonly format: OutputFormat;
  readonly traceId: string;
  readonly durationMs: number;
  readonly data?: unknown;
  readonly error?: WireError;
}

const PATH_BEARING_FLAGS = new Set<string>([
  "--output",
  "-o",
  "--out",
  "--input",
  "-i",
  "--target",
  "--file",
  "--dir",
]);

const VALID_FORMATS = new Set<OutputFormat>(["text", "json", "ndjson"]);

/**
 * 解析并规范化存在符号链接的真实路径：
 * 对尚不存在的末端路径，沿目录树向上定位最近已存在的祖先求 realpathSync，再拼接剩余相对段
 */
function resolveRealPathLexically(targetAbsPath: string): string {
  const resolved = path.resolve(targetAbsPath);
  const trailingSegments: string[] = [];
  let cursor = resolved;

  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return resolved;
    }
    trailingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }

  const realExisting = fs.realpathSync(cursor);
  return trailingSegments.length > 0
    ? path.join(realExisting, ...trailingSegments)
    : realExisting;
}

/**
 * 校验目标路径必须位于 workdir 边界之内（含符号链接防逃逸检测）
 * 越界时立即抛出 PERMISSION_DENIED（退出码 8，不可重试）
 */
export function assertWithinWorkdir(workdir: string, targetPath: string): string {
  const rootAbs = path.resolve(workdir);
  const candidateAbs = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(rootAbs, targetPath);

  const realRoot = resolveRealPathLexically(rootAbs);
  const realCandidate = resolveRealPathLexically(candidateAbs);
  const relative = path.relative(realRoot, realCandidate);

  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new WireError(
      "PERMISSION_DENIED",
      `Target path '${targetPath}' escapes workdir boundary '${workdir}'`,
      {
        hint: `Keep all input/output paths inside '${rootAbs}'`,
      },
    );
  }

  return candidateAbs;
}

/**
 * 从残余参数中提取携带路径值的选项，用于 dispatcher 预检 --workdir 越界
 */
function extractPathFlagValues(restArgv: readonly string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < restArgv.length; i += 1) {
    const token = restArgv[i]!;
    const eqIdx = token.indexOf("=");
    if (eqIdx > 0) {
      const flag = token.slice(0, eqIdx);
      if (PATH_BEARING_FLAGS.has(flag)) {
        values.push(token.slice(eqIdx + 1));
      }
      continue;
    }
    if (PATH_BEARING_FLAGS.has(token)) {
      const next = restArgv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        values.push(next);
        i += 1;
      }
    }
  }
  return values;
}

/**
 * 在解析失败兜底路径中尽量识别调用方声明的结构化格式，保证 stderr 输出符合预期格式
 */
function inferFormatHint(argv: readonly string[]): OutputFormat {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--json") return "json";
    if (token === "--ndjson") return "ndjson";
    if (token === "--format") {
      const next = argv[i + 1];
      if (next === "json" || next === "ndjson") return next;
    }
    if (token.startsWith("--format=")) {
      const val = token.slice("--format=".length);
      if (val === "json" || val === "ndjson") return val;
    }
  }
  return "text";
}

/**
 * 解析全局 CLI 标志并检测格式冲突
 */
export function parseGlobalFlags(argv: readonly string[]): ParsedGlobalFlags {
  const formatCandidates: OutputFormat[] = [];
  let dryRun = false;
  let workdir: string | undefined;
  const restArgv: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;

    if (token === "--") {
      restArgv.push(...argv.slice(i + 1));
      break;
    }

    if (token === "--json") {
      formatCandidates.push("json");
      continue;
    }

    if (token === "--ndjson") {
      formatCandidates.push("ndjson");
      continue;
    }

    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }

    if (token === "--format" || token.startsWith("--format=")) {
      let value: string | undefined;
      if (token === "--format") {
        value = argv[i + 1];
        if (value === undefined || value.startsWith("-")) {
          throw new WireError(
            "INVALID_ARGUMENT",
            "Flag '--format' requires a value: text | json | ndjson",
            { hint: "Example: --format json" },
          );
        }
        i += 1;
      } else {
        value = token.slice("--format=".length);
      }

      if (!VALID_FORMATS.has(value as OutputFormat)) {
        throw new WireError(
          "INVALID_ARGUMENT",
          `Unsupported output format '${value}'. Expected text, json, or ndjson`,
          { hint: "Use --format text, --format json, or --format ndjson" },
        );
      }
      formatCandidates.push(value as OutputFormat);
      continue;
    }

    if (token === "--workdir" || token.startsWith("--workdir=")) {
      let value: string | undefined;
      if (token === "--workdir") {
        value = argv[i + 1];
        if (value === undefined || value.length === 0) {
          throw new WireError("INVALID_ARGUMENT", "Flag '--workdir' requires a path", {
            hint: "Example: --workdir /tmp/job1",
          });
        }
        i += 1;
      } else {
        value = token.slice("--workdir=".length);
        if (value.length === 0) {
          throw new WireError("INVALID_ARGUMENT", "Flag '--workdir' requires a path", {
            hint: "Example: --workdir=/tmp/job1",
          });
        }
      }
      workdir = path.resolve(value);
      continue;
    }

    restArgv.push(token);
  }

  const distinctFormats = new Set(formatCandidates);
  if (distinctFormats.size > 1) {
    throw new WireError(
      "INVALID_ARGUMENT",
      `Conflicting output format flags: ${[...distinctFormats].join(", ")}`,
      { hint: "Specify only one of --json, --ndjson, or --format <mode>" },
    );
  }

  return {
    format: formatCandidates[0] ?? "text",
    dryRun,
    ...(workdir !== undefined ? { workdir } : {}),
    restArgv,
  };
}

/**
 * 后续 Wave 保留子命令占位清单（在各自 Wave 落地前返回 NOT_IMPLEMENTED / 9）
 */
const RESERVED_STUB_COMMANDS: readonly Omit<CommandDefinition, "handler">[] = [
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

/**
 * 中央命令分发器：负责全局标志解析、工作目录越界保护、--dry-run 拦截与统一信封输出
 */
export class CommandDispatcher {
  private readonly commands = new Map<string, CommandDefinition>();
  private readonly hooks: ExecutionHook[];
  private readonly strictAudit: boolean;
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

  private getSortedHooks(): readonly ExecutionHook[] {
    return [...this.hooks].sort(
      (a, b) => (a.priority ?? 100) - (b.priority ?? 100),
    );
  }

  /** 列出当前所有已注册命令 */
  public listCommands(): readonly CommandDefinition[] {
    return [...this.commands.values()];
  }

  /** 解析并路由执行单次 CLI 调用 */
  public async dispatch(argv: readonly string[]): Promise<DispatchOutcome> {
    const startMs = this.now();
    const traceId = this.traceIdGenerator();
    let format: OutputFormat = inferFormatHint(argv);
    let commandName: string | undefined;
    let hookContext: HookContext = {
      command: "",
      argv,
      rawArgv: argv,
      format,
      dryRun: false,
      traceId,
    };
    let finalOutcome: DispatchOutcome | undefined;

    const sortedHooks = this.getSortedHooks();

    try {
      const parsed = parseGlobalFlags(argv);
      format = parsed.format;

      const { definition, subArgv } = this.resolveCommand(parsed.restArgv);
      commandName = definition.name;
      hookContext = {
        command: definition.name,
        argv: subArgv,
        rawArgv: argv,
        format,
        dryRun: parsed.dryRun,
        ...(parsed.workdir !== undefined ? { workdir: parsed.workdir } : {}),
        traceId,
      };

      // 在任何业务逻辑或 --dry-run 前置校验路径边界，防止越界读写计划泄漏或执行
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
          args: subArgv,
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
              hint: `Use 'api-forge ${definition.name} --dry-run --json' to inspect planned parameters`,
            },
          );
        }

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
        };

        resultPayload = await definition.handler(ctx);
      }

      // 仅成功路径执行 transformOutput，允许 4.x 脱敏钩子在 stdout 写入前变换数据
      let transformedData = resultPayload.data;
      for (const hook of sortedHooks) {
        if (hook.transformOutput) {
          transformedData = await hook.transformOutput(transformedData, hookContext);
        }
      }

      const durationMs = Math.max(0, this.now() - startMs);

      this.formatter.emitSuccess({
        format,
        command: definition.name,
        data: transformedData,
        durationMs,
        traceId,
        textRenderer: resultPayload.textRenderer,
        ndjsonRecords: resultPayload.ndjsonRecords,
      });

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
      const retryArgv = ["api-forge", ...argv];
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
      if (finalOutcome !== undefined) {
        const hookResult: HookResult = {
          exitCode: finalOutcome.exitCode,
          durationMs: finalOutcome.durationMs,
          ...(finalOutcome.data !== undefined ? { data: finalOutcome.data } : {}),
          ...(finalOutcome.error !== undefined ? { error: finalOutcome.error } : {}),
        };
        for (const hook of sortedHooks) {
          if (!hook.afterExecute) continue;
          try {
            await hook.afterExecute(hookContext, hookResult);
          } catch (auditErr) {
            if (this.strictAudit) {
              throw WireError.fromUnknown(auditErr, ["api-forge", ...argv]);
            }
          }
        }
      }
    }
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

    const candidateName =
      positionals.length >= 2 && oneWord === "kb"
        ? `${positionals[0]!.token} ${positionals[1]!.token}`
        : oneWord;

    throw new WireError("INVALID_ARGUMENT", `Unknown command '${candidateName}'`, {
      hint: `Available commands: ${[...this.commands.keys()].join(", ")}`,
    });
  }
}
