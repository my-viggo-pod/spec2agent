import type { OutputFormat } from "../core/envelope.js";
import type { WireError } from "../core/exit-codes.js";

/**
 * ExecutionHook 上下文快照（只读元信息）
 */
export interface HookContext {
  readonly command: string;
  readonly argv: readonly string[];
  readonly rawArgv: readonly string[];
  readonly format: OutputFormat;
  readonly dryRun: boolean;
  readonly workdir?: string;
  readonly traceId: string;
}

/**
 * 命令结束后的观测结果，供 afterExecute 审计与计量消费
 */
export interface HookResult {
  readonly exitCode: number;
  readonly durationMs: number;
  readonly data?: unknown;
  readonly error?: WireError;
}

/**
 * Dispatcher 生命周期拦截接缝：
 * - beforeExecute: 命令执行前拦截（认证/配额/策略校验）
 * - transformOutput: 仅成功路径执行，在 stdout 输出前变换 data（如 4.x 脱敏）
 * - afterExecute: 审计钩子，strictAudit 模式下在成功输出前执行，常规模式在 finally 观察结果
 */
export interface ExecutionHook {
  readonly name: string;
  readonly priority?: number;
  beforeExecute?(ctx: HookContext): Promise<void> | void;
  transformOutput?<T = unknown>(data: T, ctx: HookContext): Promise<T> | T;
  afterExecute?(ctx: HookContext, result: HookResult): Promise<void> | void;
}

/**
 * 2.x 个人与订阅层默认透传 Hook（零开销占位实现）
 */
export const NoopExecutionHook: ExecutionHook = {
  name: "noop-default",
  priority: 1000,
  beforeExecute() {
    // 默认透传，不做拦截
  },
  transformOutput<T>(data: T): T {
    return data;
  },
  afterExecute() {
    // 默认空操作
  },
};
