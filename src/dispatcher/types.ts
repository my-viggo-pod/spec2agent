import type {
  EmitStageFn,
  EnvelopeFormatter,
  NdjsonRecord,
  OutputFormat,
} from "../core/envelope.js";
import type { WireError } from "../core/exit-codes.js";
import type { ExecutionHook } from "../seams/execution-hooks.js";

export interface CommandHandlerResult<T = unknown> {
  readonly data: T;
  readonly textRenderer?: (data: T) => string;
  readonly ndjsonRecords?: readonly NdjsonRecord[];
  readonly ndjsonRenderer?: (data: T) => readonly NdjsonRecord[];
  /** 为 true 时跳过 stdout 信封输出（用于 stdio MCP 等独占 stdout 协议流的命令） */
  readonly silent?: boolean;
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
  readonly emitStage?: EmitStageFn;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface CommandDefinition<T = any> {
  readonly name: string;
  readonly description: string;
  readonly implemented: boolean;
  readonly mutatingOrIo: boolean;
  readonly wave?: string;
  readonly handler?: (
    ctx: CommandContext,
  ) => Promise<CommandHandlerResult<T>> | CommandHandlerResult<T>;
}

export interface DispatcherOptions {
  readonly formatter?: EnvelopeFormatter;
  readonly now?: () => number;
  readonly traceIdGenerator?: () => string;
  readonly hooks?: readonly ExecutionHook[];
  readonly strictAudit?: boolean;
  readonly onHookError?: (hookName: string, err: unknown) => void;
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
