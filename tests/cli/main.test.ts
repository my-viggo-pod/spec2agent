import { describe, expect, it, vi } from "vitest";
import { exitCodesCommand } from "../../src/cli/commands/exit-codes-cmd.js";
import { runCli } from "../../src/cli/main.js";

function createCaptureStreams() {
  let stdout = "";
  let stderr = "";
  return {
    streams: {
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
    },
    read: () => ({ stdout, stderr }),
  };
}

describe("CLI main entrypoint & console isolation", () => {
  it("renders ASCII exit-codes table in text mode", async () => {
    const { streams, read } = createCaptureStreams();
    const code = await runCli(["exit-codes"], streams);

    expect(code).toBe(0);
    expect(read().stderr).toBe("");
    expect(read().stdout).toContain("CODE  NAME");
    expect(read().stdout).toContain("LLM_UNAVAILABLE");
    expect(read().stdout).toContain("NOT_IMPLEMENTED");
  });

  it("isolates concurrent console logs to per-call stderr streams and handles circular objects safely", async () => {
    const origLog = console.log;
    const origInfo = console.info;
    const origWarn = console.warn;

    const captureA = createCaptureStreams();
    const captureB = createCaptureStreams();

    const realHandler = exitCodesCommand.handler!;
    let callIdx = 0;
    const spy = vi.spyOn(exitCodesCommand, "handler").mockImplementation(async (ctx) => {
      callIdx += 1;
      const tag = callIdx === 1 ? "call-A" : "call-B";
      const circular: Record<string, unknown> = { tag };
      circular.self = circular;
      console.log(`log-${tag}`, circular, BigInt(7), new Error(`err-${tag}`));
      await new Promise((r) => setTimeout(r, tag === "call-A" ? 30 : 10));
      console.warn(`warn-${tag}`);
      return realHandler(ctx);
    });

    try {
      const [codeA, codeB] = await Promise.all([
        runCli(["exit-codes", "--json"], captureA.streams),
        runCli(["exit-codes", "--json"], captureB.streams),
      ]);

      expect(codeA).toBe(0);
      expect(codeB).toBe(0);
      expect(console.log).toBe(origLog);
      expect(console.info).toBe(origInfo);
      expect(console.warn).toBe(origWarn);

      // 每个并发调用的 stderr 仅收到自身上下文日志，互不串流且 stdout 保持合法 JSON
      expect(JSON.parse(captureA.read().stdout).ok).toBe(true);
      expect(JSON.parse(captureB.read().stdout).ok).toBe(true);
      expect(captureA.read().stderr).toContain("log-call-A");
      expect(captureA.read().stderr).toContain("warn-call-A");
      expect(captureA.read().stderr).not.toContain("call-B");
      expect(captureB.read().stderr).toContain("log-call-B");
      expect(captureB.read().stderr).toContain("warn-call-B");
      expect(captureB.read().stderr).not.toContain("call-A");
    } finally {
      spy.mockRestore();
    }
  });
});
