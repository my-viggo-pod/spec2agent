import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EnvelopeFormatter } from "../../src/core/envelope.js";
import {
  CommandDispatcher,
  assertWithinWorkdir,
  parseGlobalFlags,
} from "../../src/dispatcher/command-dispatcher.js";

function createTestDispatcher() {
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
  const dispatcher = new CommandDispatcher({
    formatter,
    now: () => 1000,
    traceIdGenerator: () => "trace-test",
  });
  return { dispatcher, read: () => ({ stdout, stderr }) };
}

describe("CommandDispatcher & global flags", () => {
  it("rejects conflicting format flags with exit code 2 and zero stdout", async () => {
    const { dispatcher, read } = createTestDispatcher();
    const outcome = await dispatcher.dispatch(["exit-codes", "--json", "--ndjson"]);

    expect(outcome.exitCode).toBe(2);
    expect(outcome.error?.code).toBe("INVALID_ARGUMENT");
    const { stdout, stderr } = read();
    expect(stdout).toBe("");
    const errEnv = JSON.parse(stderr);
    expect(errEnv.error.exit_code).toBe(2);
  });

  it("rejects unknown commands with exit code 2", async () => {
    const { dispatcher, read } = createTestDispatcher();
    const outcome = await dispatcher.dispatch(["nonexistent-cmd", "--json"]);

    expect(outcome.exitCode).toBe(2);
    expect(read().stdout).toBe("");
    expect(JSON.parse(read().stderr).error.code).toBe("INVALID_ARGUMENT");
  });

  it("returns NOT_IMPLEMENTED (exit code 9) for registered later-wave stubs", async () => {
    const { dispatcher, read } = createTestDispatcher();
    // 合成占位命令，避免随各 Wave 落地耗尽真实 stub
    dispatcher.register({
      name: "future-cmd",
      description: "synthetic reserved stub",
      implemented: false,
      mutatingOrIo: true,
      wave: "Wave X",
    });
    const outcome = await dispatcher.dispatch(["future-cmd", "--json"]);

    expect(outcome.exitCode).toBe(9);
    expect(outcome.error?.code).toBe("NOT_IMPLEMENTED");
    expect(outcome.error?.retryable).toBe(false);
    expect(read().stdout).toBe("");
    expect(JSON.parse(read().stderr).error.exit_code).toBe(9);
  });

  it("blocks paths escaping --workdir with PERMISSION_DENIED (exit code 8)", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-wd-"));
    try {
      const { dispatcher, read } = createTestDispatcher();
      const outcome = await dispatcher.dispatch([
        "publish",
        "--workdir",
        tmpRoot,
        "--output",
        "../escape.json",
        "--json",
      ]);

      expect(outcome.exitCode).toBe(8);
      expect(outcome.error?.code).toBe("PERMISSION_DENIED");
      expect(read().stdout).toBe("");
      expect(JSON.parse(read().stderr).error.exit_code).toBe(8);

      // 同时验证符号链接逃逸会被 assertWithinWorkdir 拦截
      const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-out-"));
      try {
        const linkPath = path.join(tmpRoot, "symlink-out");
        fs.symlinkSync(outsideDir, linkPath, process.platform === "win32" ? "junction" : "dir");
        expect(() =>
          assertWithinWorkdir(tmpRoot, path.join(linkPath, "secret.txt")),
        ).toThrowError(/escapes configured --workdir boundary/);
      } finally {
        fs.rmSync(outsideDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("executes --dry-run without mutating filesystem or invoking handler", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-dry-"));
    try {
      const { dispatcher, read } = createTestDispatcher();
      let handlerCalled = false;
      dispatcher.register({
        name: "parse",
        description: "Test mutating parse command",
        implemented: true,
        mutatingOrIo: true,
        handler: async () => {
          handlerCalled = true;
          fs.writeFileSync(path.join(tmpRoot, "side-effect.txt"), "bad");
          return { data: { done: true } };
        },
      });

      const outcome = await dispatcher.dispatch([
        "parse",
        "--dry-run",
        "--workdir",
        tmpRoot,
        "--output",
        "result.json",
        "--json",
      ]);

      expect(outcome.exitCode).toBe(0);
      expect(handlerCalled).toBe(false);
      expect(fs.existsSync(path.join(tmpRoot, "side-effect.txt"))).toBe(false);
      expect(fs.existsSync(path.join(tmpRoot, "result.json"))).toBe(false);
      const env = JSON.parse(read().stdout);
      expect(env.ok).toBe(true);
      expect(env.data.dryRun).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("accepts --format=<mode> and --workdir=<path> forms and rejects invalid/conflicting flags", () => {
    const parsed = parseGlobalFlags([
      "parse",
      "--format=json",
      "--workdir=/tmp/demo",
      "--dry-run",
      "--",
      "--literal-after-separator",
    ]);
    expect(parsed.format).toBe("json");
    expect(parsed.dryRun).toBe(true);
    expect(parsed.workdir).toBe(path.resolve("/tmp/demo"));
    expect(parsed.restArgv).toEqual(["parse", "--literal-after-separator"]);

    expect(() => parseGlobalFlags(["parse", "--workdir", "--dry-run"])).toThrowError(
      /non-flag directory path/,
    );
    expect(() =>
      parseGlobalFlags(["parse", "--workdir", "/tmp/a", "--workdir", "/tmp/b"]),
    ).toThrowError(/Conflicting '--workdir'/);
    expect(() => parseGlobalFlags(["parse", "--format"])).toThrowError(/requires a value/);
    expect(() => parseGlobalFlags(["parse", "--format", "xml"])).toThrowError(
      /Unsupported output format/,
    );
  });

  it("blocks dangling symlinks, null bytes, and attached/expanded path flags escaping workdir", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-dangling-"));
    try {
      const danglingLink = path.join(tmpRoot, "dangling-out");
      fs.symlinkSync(path.join(os.tmpdir(), "nonexistent-outside-target-12345.json"), danglingLink);
      expect(() => assertWithinWorkdir(tmpRoot, "dangling-out")).toThrowError(
        /escapes configured --workdir/,
      );
      expect(() => assertWithinWorkdir(tmpRoot, "bad\0path")).toThrowError(/null byte/);

      const { dispatcher, read } = createTestDispatcher();
      for (const argv of [
        ["publish", "--workdir", tmpRoot, "--output=../escape.json", "--json"],
        ["publish", "--workdir", tmpRoot, "-o../escape.json", "--json"],
        ["publish", "--workdir", tmpRoot, "--entry", "../repo", "--out-dir", "ok", "--json"],
        ["publish", "--workdir", tmpRoot, "--out-dir", "../out", "--json"],
      ]) {
        const res = await dispatcher.dispatch(argv);
        expect(res.exitCode).toBe(8);
        expect(res.error?.code).toBe("PERMISSION_DENIED");
      }

      // 验证未落地占位命令返回 NOT_IMPLEMENTED (9)，kb unknown 与缺失命令返回 INVALID_ARGUMENT (2)
      dispatcher.register({
        name: "future-cmd",
        description: "synthetic reserved stub",
        implemented: false,
        mutatingOrIo: true,
        wave: "Wave X",
      });
      const evalRes = await dispatcher.dispatch(["future-cmd", "--json"]);
      expect(evalRes.exitCode).toBe(9);
      expect((await dispatcher.dispatch(["kb", "unknown", "--json"])).exitCode).toBe(2);
      expect((await dispatcher.dispatch(["--json"])).exitCode).toBe(2);

      // 验证 redact_argv 脱敏 --api-key，且 listCommands 包含保留命令
      const redactRes = await dispatcher.dispatch([
        "publish",
        "--api-key",
        "sk-secret-value-1234",
        "--json",
      ]);
      expect(redactRes.error?.toErrorEnvelope().error.retry_argv).toContain("[REDACTED]");
      expect(redactRes.error?.toErrorEnvelope().error.retry_argv).not.toContain(
        "sk-secret-value-1234",
      );
      expect(dispatcher.listCommands().some((c) => c.name === "publish")).toBe(true);
      expect(read().stdout).toBe("");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
