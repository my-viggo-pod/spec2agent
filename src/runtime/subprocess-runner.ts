import { spawn } from "node:child_process";
import { WireError } from "../cli/exit-codes.js";
import { assertWithinWorkdir } from "../dispatcher/command-dispatcher.js";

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

export const DEFAULT_ENV_ALLOWLIST: readonly string[] = [
  "PATH",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "HOME",
];

/**
 * 根据白名单构造隔离后的子进程环境变量，绝不透传完整 process.env
 */
export function buildSanitizedEnv(
  allowlist: readonly string[] = DEFAULT_ENV_ALLOWLIST,
  overrides: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const key of allowlist) {
    const value = process.env[key];
    if (value !== undefined) {
      sanitized[key] = value;
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    sanitized[key] = value;
  }
  return sanitized;
}

/**
 * 异构 Worker 窄 IO 子进程执行器：
 * - 强制校验 cwd 位于 workdir 内（越界抛出 PERMISSION_DENIED / 8）
 * - 仅透传白名单环境变量
 * - 支持 SIGTERM -> SIGKILL 两级超时终止（抛出 WORKER_TIMEOUT / 7）
 */
export class SubprocessRunner {
  public async run(options: SubprocessOptions): Promise<SubprocessResult> {
    const targetCwd = options.cwd ?? options.workdir;
    // 在派生子进程之前强制校验工作路径边界
    const safeCwd = assertWithinWorkdir(options.workdir, targetCwd);

    const env = buildSanitizedEnv(options.envAllowlist, options.envOverrides);
    const args = options.args ? [...options.args] : [];
    const timeoutMs = options.timeoutMs ?? 30_000;
    const killGraceMs = options.killGraceMs ?? 2_000;
    const maxOutputBytes = options.maxOutputBytes ?? 4 * 1024 * 1024;
    const startMs = Date.now();

    return new Promise<SubprocessResult>((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      let timeoutTimer: NodeJS.Timeout | undefined;
      let killTimer: NodeJS.Timeout | undefined;

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;

      const child = spawn(options.command, args, {
        cwd: safeCwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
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
      };

      const finishWithError = (err: WireError) => {
        if (settled) return;
        settled = true;
        clearTimers();
        reject(err);
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > maxOutputBytes) {
          child.kill("SIGKILL");
          finishWithError(
            new WireError(
              "INTERNAL_ERROR",
              `Subprocess stdout exceeded maxOutputBytes (${maxOutputBytes})`,
            ),
          );
          return;
        }
        stdoutChunks.push(chunk);
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes > maxOutputBytes) {
          child.kill("SIGKILL");
          finishWithError(
            new WireError(
              "INTERNAL_ERROR",
              `Subprocess stderr exceeded maxOutputBytes (${maxOutputBytes})`,
            ),
          );
          return;
        }
        stderrChunks.push(chunk);
      });

      if (timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          timedOut = true;
          try {
            child.kill("SIGTERM");
          } catch {
            // 进程可能已处于退出态
          }

          killTimer = setTimeout(() => {
            try {
              if (!child.killed) {
                child.kill("SIGKILL");
              } else {
                // Node 中 child.killed 表示已发送过信号，仍需强杀以防忽略 SIGTERM
                child.kill("SIGKILL");
              }
            } catch {
              // 忽略进程已退出时的异常
            }
          }, killGraceMs);
        }, timeoutMs);
      }

      child.on("error", (err) => {
        finishWithError(
          new WireError(
            "INTERNAL_ERROR",
            `Failed to spawn worker '${options.command}': ${err.message}`,
            { cause: err },
          ),
        );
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
