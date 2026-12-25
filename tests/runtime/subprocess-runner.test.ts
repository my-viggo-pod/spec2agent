import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WireError } from "../../src/core/exit-codes.js";
import {
  SubprocessRunner,
  buildSanitizedEnv,
} from "../../src/runtime/subprocess-runner.js";

describe("SubprocessRunner isolation & timeout lifecycle", () => {
  it("passes only allowlisted environment variables and overrides", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-sub-env-"));
    const prevSecret = process.env.SPEC2AGENT_SECRET_HOST_VAR;
    process.env.SPEC2AGENT_SECRET_HOST_VAR = "top-secret-value";

    try {
      const runner = new SubprocessRunner();
      const result = await runner.run({
        command: process.execPath,
        args: [
          "-e",
          "process.stdout.write(JSON.stringify({ secret: process.env.SPEC2AGENT_SECRET_HOST_VAR ?? null, custom: process.env.ALLOWED_EXTRA ?? null, hasPath: Boolean(process.env.PATH) }))",
        ],
        workdir: tmpDir,
        envOverrides: { ALLOWED_EXTRA: "ok" },
      });

      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        secret: null,
        custom: "ok",
        hasPath: true,
      });
    } finally {
      if (prevSecret === undefined) {
        delete process.env.SPEC2AGENT_SECRET_HOST_VAR;
      } else {
        process.env.SPEC2AGENT_SECRET_HOST_VAR = prevSecret;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects working directory outside --workdir with PERMISSION_DENIED (exit 8)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-sub-wd-"));
    const runner = new SubprocessRunner();

    try {
      await runner.run({
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
        workdir: tmpDir,
        cwd: path.resolve(tmpDir, ".."),
      });
      expect.unreachable("should reject out-of-workdir cwd");
    } catch (err) {
      expect(err).toBeInstanceOf(WireError);
      expect((err as WireError).code).toBe("PERMISSION_DENIED");
      expect((err as WireError).exitCode).toBe(8);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("sends SIGTERM then escalates to SIGKILL when worker ignores SIGTERM, throwing WORKER_TIMEOUT (exit 7)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-sub-to-"));
    const runner = new SubprocessRunner();

    try {
      // 子进程捕获并忽略 SIGTERM，迫使 SubprocessRunner 在宽限期后升级为 SIGKILL
      await runner.run({
        command: process.execPath,
        args: [
          "-e",
          "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);",
        ],
        workdir: tmpDir,
        timeoutMs: 80,
        killGraceMs: 80,
      });
      expect.unreachable("should reject with WORKER_TIMEOUT");
    } catch (err) {
      expect(err).toBeInstanceOf(WireError);
      const wireErr = err as WireError;
      expect(wireErr.code).toBe("WORKER_TIMEOUT");
      expect(wireErr.exitCode).toBe(7);
      expect(wireErr.retryable).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports clean termination on SIGTERM and still reports WORKER_TIMEOUT (exit 7)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-sub-term-"));
    const runner = new SubprocessRunner();

    try {
      await runner.run({
        command: process.execPath,
        args: ["-e", "setInterval(() => {}, 1000);"],
        workdir: tmpDir,
        timeoutMs: 60,
        killGraceMs: 1000,
      });
      expect.unreachable("should reject with WORKER_TIMEOUT");
    } catch (err) {
      expect(err).toBeInstanceOf(WireError);
      expect((err as WireError).code).toBe("WORKER_TIMEOUT");
      expect((err as WireError).exitCode).toBe(7);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles stdin piping, non-zero exit codes, ENOENT, maxOutputBytes caps, and loader env denylist", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-sub-extra-"));
    const runner = new SubprocessRunner();

    try {
      // 1. stdin 管道与非零退出码 + stderr 捕获
      const okPipe = await runner.run({
        command: process.execPath,
        args: [
          "-e",
          "let d=''; process.stdin.on('data',c=>d+=c); process.stdin.on('end',()=>{process.stdout.write(d.toUpperCase()); process.stderr.write('warn'); process.exit(3);});",
        ],
        workdir: tmpDir,
        stdin: "hello",
      });
      expect(okPipe.exitCode).toBe(3);
      expect(okPipe.stdout).toBe("HELLO");
      expect(okPipe.stderr).toBe("warn");

      // 2. 早退子进程 EPIPE 防护
      const earlyExit = await runner.run({
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
        workdir: tmpDir,
        stdin: Buffer.alloc(1024 * 64, "a"),
      });
      expect(earlyExit.exitCode).toBe(0);

      // 3. maxOutputBytes 超限拦截
      await expect(
        runner.run({
          command: process.execPath,
          args: ["-e", "process.stdout.write('x'.repeat(2048))"],
          workdir: tmpDir,
          maxOutputBytes: 256,
        }),
      ).rejects.toThrow(/maxOutputBytes/);

      // 4. ENOENT 派生失败
      await expect(
        runner.run({
          command: "nonexistent-spec2agent-binary-xyz",
          workdir: tmpDir,
        }),
      ).rejects.toThrow(/Failed to spawn/);

      // 5. 注入环境变量拦截 (PERMISSION_DENIED / 8) 与无效数值校验 (INVALID_ARGUMENT / 2)
      await expect(
        runner.run({
          command: process.execPath,
          workdir: tmpDir,
          envOverrides: { NODE_OPTIONS: "--require=/tmp/evil.js" },
        }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED", exitCode: 8 });

      expect(() =>
        buildSanitizedEnv(["PATH", "LD_PRELOAD"]),
      ).toThrowError(/Forbidden environment variable/);

      await expect(
        runner.run({
          command: process.execPath,
          workdir: tmpDir,
          timeoutMs: 0,
        }),
      ).rejects.toMatchObject({ code: "INVALID_ARGUMENT", exitCode: 2 });

      // 6. 孙进程随进程组在超时后同步被清理（不因孙进程持有 stdio 而挂起）
      await expect(
        runner.run({
          command: process.execPath,
          args: [
            "-e",
            "const { spawn } = require('child_process'); spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' }); setInterval(() => {}, 1000);",
          ],
          workdir: tmpDir,
          timeoutMs: 80,
          killGraceMs: 80,
        }),
      ).rejects.toMatchObject({ code: "WORKER_TIMEOUT", exitCode: 7 });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
