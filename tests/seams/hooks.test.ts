import { describe, expect, it } from "vitest";
import { EnvelopeFormatter } from "../../src/core/envelope.js";
import { WireError } from "../../src/core/exit-codes.js";
import { CommandDispatcher } from "../../src/dispatcher/command-dispatcher.js";
import {
  NoopExecutionHook,
  type ExecutionHook,
  type HookResult,
} from "../../src/seams/execution-hooks.js";

function createHookTestDispatcher(hooks: ExecutionHook[] = [NoopExecutionHook]) {
  let stdout = "";
  let stderr = "";
  const formatter = new EnvelopeFormatter({
    stdout: {
      write(chunk: string | Uint8Array): boolean {
        stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    },
    stderr: {
      write(chunk: string | Uint8Array): boolean {
        stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    },
  });
  let ticks = 100;
  const dispatcher = new CommandDispatcher({
    formatter,
    hooks,
    now: () => {
      ticks += 5;
      return ticks;
    },
    traceIdGenerator: () => "trace-hook",
  });
  return { dispatcher, read: () => ({ stdout, stderr }) };
}

describe("Dispatcher ExecutionHook seam", () => {
  it("runs hooks in priority order: beforeExecute -> handler -> transformOutput -> afterExecute", async () => {
    const events: string[] = [];
    let observedAfter: HookResult | undefined;

    const hookA: ExecutionHook = {
      name: "first",
      priority: 10,
      beforeExecute(ctx) {
        events.push(`before:first:${ctx.command}`);
      },
      transformOutput<T>(data: T): T {
        events.push("transform:first");
        return { ...(data as Record<string, unknown>), redacted: true } as T;
      },
      afterExecute(_ctx, result) {
        events.push(`after:first:${result.exitCode}`);
        observedAfter = result;
      },
    };

    const hookB: ExecutionHook = {
      name: "second",
      priority: 20,
      beforeExecute() {
        events.push("before:second");
      },
      transformOutput<T>(data: T): T {
        events.push("transform:second");
        return { ...(data as Record<string, unknown>), audited: true } as T;
      },
      afterExecute() {
        events.push("after:second");
      },
    };

    const { dispatcher, read } = createHookTestDispatcher([hookB, hookA]);
    dispatcher.register({
      name: "demo",
      description: "Demo command",
      implemented: true,
      mutatingOrIo: false,
      handler: () => {
        events.push("handler");
        return { data: { value: 42 } };
      },
    });

    const outcome = await dispatcher.dispatch(["demo", "--json"]);
    expect(outcome.exitCode).toBe(0);
    expect(events).toEqual([
      "before:first:demo",
      "before:second",
      "handler",
      "transform:first",
      "transform:second",
      "after:first:0",
      "after:second",
    ]);

    const envelope = JSON.parse(read().stdout);
    expect(envelope.data).toEqual({ value: 42, redacted: true, audited: true });
    expect(observedAfter?.exitCode).toBe(0);
    expect(observedAfter?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("skips transformOutput and still triggers afterExecute when handler throws WireError", async () => {
    const events: string[] = [];
    let observedAfter: HookResult | undefined;

    const hook: ExecutionHook = {
      name: "audit",
      beforeExecute() {
        events.push("before");
      },
      transformOutput(data) {
        events.push("transform-should-not-run");
        return data;
      },
      afterExecute(_ctx, result) {
        events.push(`after:${result.exitCode}:${result.error?.code}`);
        observedAfter = result;
      },
    };

    const { dispatcher, read } = createHookTestDispatcher([hook]);
    dispatcher.register({
      name: "failing",
      description: "Fails with GATE_BLOCKED",
      implemented: true,
      mutatingOrIo: false,
      handler: () => {
        events.push("handler");
        throw new WireError("GATE_BLOCKED", "Blocked by quality gate");
      },
    });

    const outcome = await dispatcher.dispatch(["failing", "--json"]);
    expect(outcome.exitCode).toBe(6);
    expect(read().stdout).toBe("");
    expect(events).toEqual(["before", "handler", "after:6:GATE_BLOCKED"]);
    expect(observedAfter?.error?.code).toBe("GATE_BLOCKED");
  });

  it("aborts handler if beforeExecute rejects while still invoking afterExecute", async () => {
    const events: string[] = [];
    const hook: ExecutionHook = {
      name: "auth-guard",
      beforeExecute() {
        events.push("before");
        throw new WireError("AUTH_REQUIRED", "Missing credentials");
      },
      afterExecute(_ctx, result) {
        events.push(`after:${result.exitCode}`);
      },
    };

    const { dispatcher } = createHookTestDispatcher([hook]);
    dispatcher.register({
      name: "secret-op",
      description: "Requires auth",
      implemented: true,
      mutatingOrIo: false,
      handler: () => {
        events.push("handler-should-not-run");
        return { data: {} };
      },
    });

    const outcome = await dispatcher.dispatch(["secret-op", "--json"]);
    expect(outcome.exitCode).toBe(8);
    expect(events).toEqual(["before", "after:8"]);
  });

  it("handles strictAudit failure before stdout emission and applies transformOutput to ndjson/text", async () => {
    let stdout = "";
    let stderr = "";
    const hookErrors: string[] = [];
    const formatter = new EnvelopeFormatter({
      stdout: {
        write(chunk: string | Uint8Array): boolean {
          stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
          return true;
        },
      },
      stderr: {
        write(chunk: string | Uint8Array): boolean {
          stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
          return true;
        },
      },
    });

    const strictDispatcher = new CommandDispatcher({
      formatter,
      strictAudit: true,
      hooks: [
        {
          name: "failing-audit",
          afterExecute() {
            throw new WireError("INTERNAL_ERROR", "audit disk full");
          },
        },
      ],
    });
    strictDispatcher.register({
      name: "ok-cmd",
      description: "Would succeed if audit passed",
      implemented: true,
      mutatingOrIo: false,
      handler: () => ({ data: { secret: "token" } }),
    });

    const strictOutcome = await strictDispatcher.dispatch(["ok-cmd", "--json"]);
    expect(strictOutcome.exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(JSON.parse(stderr).error.message).toContain("audit disk full");

    // 非严格模式调 onHookError；transformOutput 同步生效于 ndjsonRenderer 与 textRenderer
    stdout = "";
    stderr = "";
    const normalDispatcher = new CommandDispatcher({
      formatter,
      strictAudit: false,
      onHookError: (hookName) => hookErrors.push(hookName),
      hooks: [
        {
          name: "redactor",
          transformOutput<T>(data: T): T {
            return { ...(data as Record<string, unknown>), secret: "[REDACTED]" } as T;
          },
          afterExecute() {
            throw new Error("non-blocking audit warn");
          },
        },
      ],
    });
    normalDispatcher.registerHook({
      name: "second-hook",
      priority: 1,
      beforeExecute() {},
    });
    normalDispatcher.register({
      name: "stream-cmd",
      description: "Supports ndjson and text",
      implemented: true,
      mutatingOrIo: false,
      handler: () => ({
        data: { secret: "raw-secret" },
        textRenderer: (d) => `val=${(d as { secret: string }).secret}`,
        ndjsonRenderer: (d) => [{ type: "item", payload: d }],
      }),
    });

    const ndjsonRes = await normalDispatcher.dispatch(["stream-cmd", "--ndjson"]);
    expect(ndjsonRes.exitCode).toBe(0);
    expect(JSON.parse(stdout.trim()).payload.secret).toBe("[REDACTED]");
    expect(hookErrors).toEqual(["redactor"]);

    stdout = "";
    const textRes = await normalDispatcher.dispatch(["stream-cmd"]);
    expect(textRes.exitCode).toBe(0);
    expect(stdout).toBe("val=[REDACTED]\n");
  });
});
