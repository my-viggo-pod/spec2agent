import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WireError } from "../../src/core/exit-codes.js";
import type { SubprocessRequest, SubprocessResult, SubprocessRunner } from "../../src/runtime/subprocess-runner.js";
import { runSmokeLoop } from "../../src/verification/smoke-runner.js";
import type { MockBundle } from "../../src/verification/types.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

const EMPTY_BUNDLE: MockBundle = {
  specTitle: "Smoke Test API",
  specVersion: "1.0.0",
  endpoints: [
    {
      method: "GET",
      path: "/health",
      operationId: "getHealth",
      tag: "system",
      summary: "Health check",
      responses: {
        ok200: { status: 200, contentType: "application/json", body: { ok: true } },
        err4xx: { status: 400, contentType: "application/json", body: { error: "bad" } },
        err5xx: { status: 500, contentType: "application/json", body: { error: "boom" } },
      },
    },
  ],
};

function makeFakeRunner(
  handler: (req: SubprocessRequest, callIndex: number) => Promise<SubprocessResult> | SubprocessResult,
): { runner: SubprocessRunner; calls: SubprocessRequest[] } {
  const calls: SubprocessRequest[] = [];
  const runner = {
    async run(req: SubprocessRequest): Promise<SubprocessResult> {
      calls.push(req);
      return handler(req, calls.length);
    },
  } as unknown as SubprocessRunner;
  return { runner, calls };
}

describe("verification/smoke-runner", () => {
  it("rejects --target live without --base-url and out-of-range maxRetries", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-smoke-arg-"));
    tempDirs.push(tmp);
    const { runner } = makeFakeRunner(() => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
      durationMs: 1,
      timedOut: false,
      truncated: false,
    }));

    await expect(
      runSmokeLoop({
        bundle: EMPTY_BUNDLE,
        suiteDir: tmp,
        workdir: tmp,
        target: "live",
        gateMode: "smoke",
        runner,
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });

    await expect(
      runSmokeLoop({
        bundle: EMPTY_BUNDLE,
        suiteDir: tmp,
        workdir: tmp,
        target: "mock",
        baseUrl: "http://127.0.0.1:4000",
        gateMode: "smoke",
        maxRetries: 11,
        runner,
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("retries failed pytest run, parses FAILED lines, and exits early when a subsequent attempt passes", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-smoke-retry-"));
    tempDirs.push(tmp);

    const { runner, calls } = makeFakeRunner((_req, idx) => {
      if (idx === 1) {
        return {
          exitCode: 1,
          stdout: "FAILED tests/test_api.py::test_health - AssertionError\n1 failed",
          stderr: "",
          durationMs: 12,
          timedOut: false,
          truncated: false,
        };
      }
      return {
        exitCode: 0,
        stdout: "1 passed in 0.02s",
        stderr: "",
        durationMs: 8,
        timedOut: false,
        truncated: false,
      };
    });

    const report = await runSmokeLoop({
      bundle: EMPTY_BUNDLE,
      suiteDir: tmp,
      workdir: tmp,
      target: "live",
      baseUrl: "http://127.0.0.1:4000",
      gateMode: "smoke",
      maxRetries: 3,
      runner,
    });

    expect(report.passed).toBe(true);
    expect(report.blocked).toBe(false);
    expect(report.attempts).toHaveLength(2);
    expect(report.attempts[0]!.passed).toBe(false);
    expect(report.attempts[0]!.failures).toEqual([
      "tests/test_api.py::test_health - AssertionError",
    ]);
    expect(report.attempts[1]!.passed).toBe(true);
    expect(calls[0]!.envOverrides).toEqual({
      APIFORGE_BASE_URL: "http://127.0.0.1:4000",
      APIFORGE_TARGET: "live",
    });
  });

  it("throws GATE_BLOCKED (exit code 6) when retries are exhausted in smoke gate mode", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-smoke-block-"));
    tempDirs.push(tmp);

    const { runner, calls } = makeFakeRunner(() => ({
      exitCode: 1,
      stdout: "FAILED test_contract.py::test_orders",
      stderr: "",
      durationMs: 5,
      timedOut: false,
      truncated: false,
    }));

    try {
      await runSmokeLoop({
        bundle: EMPTY_BUNDLE,
        suiteDir: tmp,
        workdir: tmp,
        target: "live",
        baseUrl: "http://127.0.0.1:4000",
        gateMode: "smoke",
        maxRetries: 1,
        runner,
      });
      expect.unreachable("should have thrown GATE_BLOCKED");
    } catch (err) {
      expect(err).toBeInstanceOf(WireError);
      expect((err as WireError).code).toBe("GATE_BLOCKED");
      expect((err as WireError).exitCode).toBe(6);
      expect((err as WireError).message).toContain("test_contract.py::test_orders");
    }
    expect(calls).toHaveLength(2);
  });

  it("returns non-blocking report in gateMode=off and starts/closes managed local mock server when baseUrl is omitted", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-smoke-off-"));
    tempDirs.push(tmp);

    let observedUrl = "";
    const { runner } = makeFakeRunner(async (req) => {
      observedUrl = req.envOverrides?.APIFORGE_BASE_URL ?? "";
      // Verify the managed mock server is actually reachable during the attempt
      const res = await fetch(`${observedUrl}/health`);
      expect(res.status).toBe(200);
      return {
        exitCode: 2,
        stdout: "",
        stderr: "pytest collection error",
        durationMs: 4,
        timedOut: false,
        truncated: false,
      };
    });

    const report = await runSmokeLoop({
      bundle: EMPTY_BUNDLE,
      suiteDir: tmp,
      workdir: tmp,
      target: "mock",
      gateMode: "off",
      maxRetries: 0,
      runner,
    });

    expect(report.passed).toBe(false);
    expect(report.blocked).toBe(false);
    expect(report.baseUrl).toBe(observedUrl);
    expect(report.attempts[0]!.failures).toEqual(["pytest collection error"]);
    // Managed server should be closed in finally
    await expect(fetch(`${observedUrl}/health`)).rejects.toThrow();
  });
});
