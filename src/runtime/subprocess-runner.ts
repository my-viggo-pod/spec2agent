import { type ChildProcess, spawn } from "node:child_process";
import { WireError } from "../core/exit-codes.js";
import { assertWithinWorkdir } from "../core/workdir-guard.js";
import { getEnvCaseInsensitive, getPlatformEnvAllowlist } from "./platform.js";

const MAX_TIMER_MS = 2_147_483_647;

export interface SubprocessOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly workdir: string;
  readonly cwd?: string;
  readonly envAllowlist?: readonly string[];
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly stdin?: string | Buffer;
  readonly timeoutMs?: number;
  readonly killGraceMs?: number;
  readonly maxOutputBytes?: number;
}

export interface SubprocessResult {
  readonly exitCode: number;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

// 默认环境白名单收窄为最小运行必需集合，不透传宿主机 HOME/TMPDIR 等敏感路径
export const DEFAULT_ENV_ALLOWLIST: readonly string[] = ["PATH", "LANG", "LC_ALL"];

const FORBIDDEN_INJECTION_ENV_KEYS = new Set<string>([
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "NODE_OPTIONS",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "BASH_ENV",
  "ENV",
  "RUBYOPT",
  "PERL5OPT",
]);

function assertFiniteBoundedInt(
  value: number,
  name: string,
  minValue: number,
  maxValue = MAX_TIMER_MS,
): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < minValue || value > maxValue) {
    throw new WireError(
      "INVALID_ARGUMENT",
      `Subprocess option '${name}' must be an integer between ${minValue} and ${maxValue}`,
    );
  }
  return value;
}

export function terminateProcessTree(
  child: ChildProcess,
  signal: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform === "win32" && child.pid !== undefined) {
    try {
      const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.on("error", () => {
        try {
          child.kill(signal);
        } catch {
          // 忽略进程已退出
        }
      });
      killer.unref?.();
      return;
    } catch {
      // taskkill 不可用时回退单进程 kill
    }
  }
  if (platform !== "win32" && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // 进程组可能尚未创建或已退出，回退单进程信号
    }
  }
  try {
    child.kill(signal);
  } catch {
    // 忽略进程已退出的异常
  }
}

/**
 * 根据白名单构造隔离后的子进程环境变量，拦截动态库/解释器加载器注入变量
 */
export function buildSanitizedEnv(
  allowlist: readonly string[] = DEFAULT_ENV_ALLOWLIST,
  overrides: Readonly<Record<string, string>> = {},
  platform: NodeJS.Platform = process.platform,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  const effectiveAllowlist = getPlatformEnvAllowlist(allowlist, platform);
  for (const key of effectiveAllowlist) {
    if (FORBIDDEN_INJECTION_ENV_KEYS.has(key.toUpperCase())) {
      throw new WireError(
        "PERMISSION_DENIED",
        `Forbidden environment variable '${key}' in allowlist`,
      );
    }
    const value = getEnvCaseInsensitive(key, sourceEnv, platform);
    if (value !== undefined) {
      sanitized[key] = value;
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (FORBIDDEN_INJECTION_ENV_KEYS.has(key.toUpperCase())) {
      throw new WireError(
        "PERMISSION_DENIED",
        `Forbidden loader/runtime injection override '${key}'`,
        { hint: "Remove dynamic linker or runtime option overrides from worker env" },
      );
    }
    sanitized[key] = value;
  }
  return sanitized;
}

/**
 * 异构 Worker 窄 IO 子进程执行器：
 * - 强制校验 cwd 位于 workdir 内（越界抛出 PERMISSION_DENIED / 8）
 * - 仅透传白名单环境变量并阻断加载器注入变量
 * - 启用 POSIX detached 进程组支持 SIGTERM -> SIGKILL 两级全树终止（WORKER_TIMEOUT / 7）
 */
export class SubprocessRunner {
  public async run(options: SubprocessOptions): Promise<SubprocessResult> {
    if (!options.command || options.command.trim().length === 0 || options.command.includes("\0")) {
      throw new WireError("INVALID_ARGUMENT", "Subprocess 'command' must be a non-empty string");
    }
    if (!options.workdir || options.workdir.trim().length === 0 || options.workdir.includes("\0")) {
      throw new WireError("INVALID_ARGUMENT", "Subprocess 'workdir' must be a non-empty path");
    }

    const timeoutMs = assertFiniteBoundedInt(options.timeoutMs ?? 30_000, "timeoutMs", 1);
    const killGraceMs = assertFiniteBoundedInt(options.killGraceMs ?? 2_000, "killGraceMs", 0);
    const maxOutputBytes = assertFiniteBoundedInt(
      options.maxOutputBytes ?? 4 * 1024 * 1024,
      "maxOutputBytes",
      1,
      Number.MAX_SAFE_INTEGER,
    );

    const targetCwd = options.cwd ?? options.workdir;
    const safeCwd = assertWithinWorkdir(options.workdir, targetCwd);
    const env = buildSanitizedEnv(options.envAllowlist, options.envOverrides);
    const args = options.args ? [...options.args] : [];
    const startMs = Date.now();

    return new Promise<SubprocessResult>((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      let timeoutTimer: NodeJS.Timeout | undefined;
      let killTimer: NodeJS.Timeout | undefined;
      let exitDrainTimer: NodeJS.Timeout | undefined;

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let totalOutputBytes = 0;

      const child = spawn(options.command, args, {
        cwd: safeCwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });

      const clearTimers = () => {
        if (timeoutTimer !== undefined) {
          clearTimeout(timeoutTimer);
          timeoutTimer = undefined;
        }
        if (killTimer !== undefined) {
          clearTimeout(killTimer);
          killTimer = undefined;
        }
        if (exitDrainTimer !== undefined) {
          clearTimeout(exitDrainTimer);
          exitDrainTimer = undefined;
        }
      };

      const finishWithError = (err: WireError) => {
        if (settled) return;
        settled = true;
        clearTimers();
        child.stdout?.destroy();
        child.stderr?.destroy();
        reject(err);
      };

      const handleChunk = (targetChunks: Buffer[], chunk: Buffer) => {
        if (settled) return;
        totalOutputBytes += chunk.length;
        if (totalOutputBytes > maxOutputBytes) {
          terminateProcessTree(child, "SIGKILL");
          finishWithError(
            new WireError(
              "INTERNAL_ERROR",
              `Subprocess output exceeded maxOutputBytes (${maxOutputBytes})`,
            ),
          );
          return;
        }
        targetChunks.push(chunk);
      };

      child.stdout?.on("data", (chunk: Buffer) => handleChunk(stdoutChunks, chunk));
      child.stderr?.on("data", (chunk: Buffer) => handleChunk(stderrChunks, chunk));

      // 防御子进程早退导致写入 stdin 时抛出未捕获 EPIPE
      child.stdin?.on("error", () => {
        // 忽略 EPIPE / ERR_STREAM_DESTROYED，由进程 exit/close 事件汇报真实退出码
      });

      timeoutTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        terminateProcessTree(child, "SIGTERM");

        killTimer = setTimeout(() => {
          if (settled) return;
          terminateProcessTree(child, "SIGKILL");
        }, killGraceMs);
        killTimer.unref?.();
      }, timeoutMs);
      timeoutTimer.unref?.();

      child.on("error", (err) => {
        finishWithError(
          new WireError(
            "INTERNAL_ERROR",
            `Failed to spawn worker '${options.command}': ${err.message}`,
            { cause: err },
          ),
        );
      });

      child.on("exit", (_code, signal) => {
        if (!timedOut || settled) return;
        // 若脱离进程组的孙进程仍持有 stdio 管道，设短兜底定时销毁流避免 Promise 永久挂起
        exitDrainTimer = setTimeout(() => {
          finishWithError(
            new WireError(
              "WORKER_TIMEOUT",
              `Worker '${options.command}' timed out after ${timeoutMs}ms`,
              {
                hint: `Increase timeout budget or check worker health (signal=${signal ?? "SIGTERM"})`,
              },
            ),
          );
        }, 50);
        exitDrainTimer.unref?.();
      });

      child.on("close", (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimers();
        const durationMs = Math.max(0, Date.now() - startMs);

        if (timedOut) {
          reject(
            new WireError(
              "WORKER_TIMEOUT",
              `Worker '${options.command}' timed out after ${timeoutMs}ms`,
              {
                hint: `Increase timeout budget or check worker health (signal=${signal ?? "SIGTERM"})`,
              },
            ),
          );
          return;
        }

        resolve({
          exitCode: code ?? 1,
          signal,
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
          durationMs,
        });
      });

      if (options.stdin !== undefined) {
        child.stdin?.write(options.stdin);
      }
      child.stdin?.end();
    });
  }
}
