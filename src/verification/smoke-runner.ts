import { WireError } from "../core/exit-codes.js";
import { SubprocessRunner } from "../runtime/subprocess-runner.js";
import { startLocalMockServer, type RunningMockServer } from "./mock-server.js";
import {
  DEFAULT_GATE_SMOKE_RETRIES,
  type EvalTarget,
  type GateMode,
  type MockBundle,
  type SmokeAttempt,
  type SmokeReport,
} from "./types.js";

function parsePytestFailures(output: string): string[] {
  const failures: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^FAILED\s+(.+)$/.exec(line.trim());
    if (match?.[1]) {
      failures.push(match[1].trim());
    }
  }
  return failures;
}

export interface RunSmokeOptions {
  readonly bundle: MockBundle;
  readonly suiteDir: string;
  readonly workdir: string;
  readonly target: EvalTarget;
  readonly baseUrl?: string;
  readonly gateMode: GateMode;
  readonly maxRetries?: number;
  readonly timeoutMs?: number;
  readonly runner?: SubprocessRunner;
}

/**
 * 三段式 ingest -> analyze -> smoke 本地 pytest 回环（SubprocessRunner SIGTERM->SIGKILL，超限触发 GATE_BLOCKED / 6）
 */
export async function runSmokeLoop(options: RunSmokeOptions): Promise<SmokeReport> {
  if (options.target === "live" && !options.baseUrl) {
    throw new WireError(
      "INVALID_ARGUMENT",
      "--target live requires an explicit --base-url <url>",
    );
  }

  const maxRetries = options.maxRetries ?? DEFAULT_GATE_SMOKE_RETRIES;
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 10) {
    throw new WireError("INVALID_ARGUMENT", "--max-retries must be an integer in 0..10");
  }

  const runner = options.runner ?? new SubprocessRunner();
  const timeoutMs = options.timeoutMs ?? 30_000;
  let managedServer: RunningMockServer | undefined;
  let baseUrl = options.baseUrl ?? "";

  if (options.target === "mock" && !baseUrl) {
    managedServer = await startLocalMockServer({ bundle: options.bundle, port: 0 });
    baseUrl = managedServer.url;
  }

  const attempts: SmokeAttempt[] = [];
  let passed = false;

  try {
    const totalRuns = 1 + maxRetries;
    for (let attempt = 1; attempt <= totalRuns; attempt += 1) {
      const res = await runner.run({
        command: process.env.APIFORGE_PYTHON_BIN?.trim() || "python3",
        args: ["-m", "pytest", "-q", "--tb=short", options.suiteDir],
        workdir: options.workdir,
        cwd: options.suiteDir,
        timeoutMs,
        killGraceMs: 1_500,
        envAllowlist: ["PATH", "LANG", "LC_ALL", "HOME"],
        envOverrides: {
          APIFORGE_BASE_URL: baseUrl,
          APIFORGE_TARGET: options.target,
        },
      });
      const combined = `${res.stdout}\n${res.stderr}`;
      const failures = res.exitCode === 0 ? [] : parsePytestFailures(combined);
      if (res.exitCode !== 0 && failures.length === 0) {
        failures.push(combined.trim().split(/\r?\n/).slice(-3).join(" | ") || `pytest exit ${res.exitCode}`);
      }
      const ok = res.exitCode === 0;
      attempts.push({
        attempt,
        exitCode: res.exitCode,
        passed: ok,
        durationMs: res.durationMs,
        failures,
      });
      if (ok) {
        passed = true;
        break;
      }
    }
  } finally {
    await managedServer?.close();
  }

  const blocked = !passed && options.gateMode === "smoke";
  const report: SmokeReport = {
    stages: ["ingest", "analyze", "smoke"],
    target: options.target,
    baseUrl,
    gateMode: options.gateMode,
    maxRetries,
    attempts,
    passed,
    blocked,
  };

  if (blocked) {
    const lastFailures = attempts[attempts.length - 1]?.failures ?? [];
    throw new WireError(
      "GATE_BLOCKED",
      `Smoke verification blocked after ${attempts.length} attempt(s) (maxRetries=${maxRetries}): ${lastFailures.slice(0, 3).join("; ")}`,
      {
        hint: "Fix failing endpoints or inspect generated pytest suite; rerun with --gate-mode off for non-blocking diagnostics",
      },
    );
  }

  return report;
}
