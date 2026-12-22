import { describe, expect, it } from "vitest";
import { waitForShutdownSignal } from "../../src/cli/commands/arg-utils.js";
import { assertWithinWorkdir, normalizeDriveLetter } from "../../src/core/workdir-guard.js";
import {
  formatCrossPlatformHint,
  getEnvCaseInsensitive,
  getPlatformEnvAllowlist,
  resolveExecutableName,
  resolvePythonBin,
  resolveToolCommand,
  resolveVenvPython,
  unwrapWindowsCmdShim,
} from "../../src/runtime/platform.js";
import { buildSanitizedEnv } from "../../src/runtime/subprocess-runner.js";

describe("cross-platform runtime abstraction (Issue #21 Slice 1)", () => {
  it("looks up env vars case-insensitively on win32 and case-sensitively on POSIX", () => {
    const env = { Path: "C:\\Python312;C:\\Windows\\System32", SystemRoot: "C:\\Windows" };
    expect(getEnvCaseInsensitive("PATH", env, "win32")).toBe("C:\\Python312;C:\\Windows\\System32");
    expect(getEnvCaseInsensitive("SYSTEMROOT", env, "win32")).toBe("C:\\Windows");
    expect(getEnvCaseInsensitive("PATH", env, "linux")).toBeUndefined();
    expect(getEnvCaseInsensitive("Path", env, "linux")).toBe("C:\\Python312;C:\\Windows\\System32");
  });

  it("expands allowlist with minimal Windows runtime vars on win32 only", () => {
    const winList = getPlatformEnvAllowlist(["PATH", "LANG", "path"], "win32");
    expect(winList).toContain("PATH");
    expect(winList).toContain("SystemRoot");
    expect(winList).toContain("COMSPEC");
    expect(winList).toContain("PATHEXT");
    expect(winList).toContain("TEMP");
    expect(winList).toContain("TMP");
    expect(winList.filter((k) => k.toUpperCase() === "PATH")).toHaveLength(1);

    const linuxList = getPlatformEnvAllowlist(["PATH", "LANG"], "linux");
    expect(linuxList).toEqual(["PATH", "LANG"]);
  });

  it("buildSanitizedEnv forwards Windows SystemRoot/COMSPEC/Path and still blocks injection vars", () => {
    const env = {
      Path: "C:\\Tools",
      SystemRoot: "C:\\Windows",
      COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      SECRET_TOKEN: "should-not-leak",
    };
    const sanitized = buildSanitizedEnv(["PATH"], {}, "win32", env);
    expect(sanitized.PATH).toBe("C:\\Tools");
    expect(sanitized.SystemRoot).toBe("C:\\Windows");
    expect(sanitized.COMSPEC).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(sanitized.SECRET_TOKEN).toBeUndefined();

    expect(() => buildSanitizedEnv(["PATH", "ld_preload"], {}, "win32", env)).toThrow();
    expect(() => buildSanitizedEnv(["PATH"], { node_options: "--inspect" }, "win32", env)).toThrow();
  });

  it("resolves executable names and venv python paths across win32/darwin/linux", () => {
    expect(resolveExecutableName("go-ast-extractor", "win32")).toBe("go-ast-extractor.exe");
    expect(resolveExecutableName("tool.exe", "win32")).toBe("tool.exe");
    expect(resolveExecutableName("tool.cmd", "win32")).toBe("tool.cmd");
    expect(resolveExecutableName("go-ast-extractor", "linux")).toBe("go-ast-extractor");
    expect(resolveExecutableName("WeKnora-lite", "darwin")).toBe("WeKnora-lite");

    expect(resolveVenvPython("C:\\repo\\.tools\\venv-markitdown", "win32")).toBe(
      "C:\\repo\\.tools\\venv-markitdown\\Scripts\\python.exe",
    );
    expect(resolveVenvPython("/repo/.tools/venv-markitdown", "linux")).toBe(
      "/repo/.tools/venv-markitdown/bin/python",
    );
  });

  it("resolves Python executable with env override and win32 py -3 fallback", () => {
    expect(
      resolvePythonBin("SPEC2AGENT_PYTHON_BIN", {
        platform: "win32",
        env: { SPEC2AGENT_PYTHON_BIN: "C:\\custom\\python.exe" },
      }),
    ).toEqual({ command: "C:\\custom\\python.exe", args: [] });

    expect(
      resolvePythonBin("SPEC2AGENT_PYTHON_BIN", {
        platform: "win32",
        env: { Path: "C:\\Windows" },
        existsSync: (p) => p === "C:\\Windows\\py.exe",
      }),
    ).toEqual({ command: "C:\\Windows\\py.exe", args: ["-3"] });

    expect(
      resolvePythonBin("SPEC2AGENT_PYTHON_BIN", {
        platform: "linux",
        env: {},
      }),
    ).toEqual({ command: "python3", args: [] });
  });

  it("unwraps Windows npm .cmd shims to process.execPath + JS entrypoint without shell", () => {
    const shimPath = "C:\\work\\node_modules\\.bin\\openapi-mcp-generator.cmd";
    const jsEntry = "C:\\work\\node_modules\\openapi-mcp-generator\\dist\\cli.js";
    const shimBody = `@ECHO off\r\n"%_prog%"  "%dp0%\\..\\openapi-mcp-generator\\dist\\cli.js" %*\r\n`;

    const unwrapped = unwrapWindowsCmdShim(shimPath, {
      existsSync: (p) => p === shimPath || p === jsEntry,
      readFileSync: () => shimBody,
    });
    expect(unwrapped).toEqual({ command: process.execPath, args: [jsEntry] });

    const viaTool = resolveToolCommand(["openapi-mcp-generator"], {
      platform: "win32",
      extraDirs: ["C:\\work\\node_modules\\.bin"],
      env: {},
      existsSync: (p) => p === shimPath || p === jsEntry,
      readFileSync: () => shimBody,
    });
    expect(viaTool).toEqual({ command: process.execPath, args: [jsEntry] });
  });

  it("formats cross-platform hints without hardcoded .sh on win32", () => {
    expect(formatCrossPlatformHint("setup-paddleocr-venv", "or pass --ocr off", "win32")).toContain(
      "scripts\\setup-paddleocr-venv.ps1",
    );
    expect(formatCrossPlatformHint("setup-paddleocr-venv", "or pass --ocr off", "linux")).toBe(
      "Run scripts/setup-paddleocr-venv.sh; or pass --ocr off",
    );
  });

  it("normalizes Windows drive-letter case in workdir-guard while preserving POSIX case sensitivity", () => {
    expect(normalizeDriveLetter("c:\\work\\repo", "win32")).toBe("C:\\work\\repo");
    expect(normalizeDriveLetter("/tmp/repo", "linux")).toBe("/tmp/repo");

    const inside = assertWithinWorkdir("C:\\work\\repo", "c:\\work\\repo\\spec.json", "win32");
    expect(inside).toBe("C:\\work\\repo\\spec.json");

    expect(() =>
      assertWithinWorkdir("C:\\work\\repo", "D:\\other\\spec.json", "win32"),
    ).toThrow(/escapes configured --workdir/);

    expect(() =>
      assertWithinWorkdir("/tmp/RepoCaseTest", "/tmp/repocasetest/spec.json", "linux"),
    ).toThrow(/escapes configured --workdir/);
  });

  it("cleans up shutdown signal listeners including SIGBREAK on win32", async () => {
    const before = process.listenerCount("SIGBREAK");
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const waitPromise = waitForShutdownSignal([gate], false, "win32");
    expect(process.listenerCount("SIGBREAK")).toBe(before + 1);
    release();
    await waitPromise;
    expect(process.listenerCount("SIGBREAK")).toBe(before);
  });
});
