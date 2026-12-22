import fs from "node:fs";
import path from "node:path";

export type PlatformKind = NodeJS.Platform;

export interface PlatformRuntimeDeps {
  readonly platform?: PlatformKind;
  readonly env?: NodeJS.ProcessEnv;
  readonly existsSync?: (p: string) => boolean;
  readonly readFileSync?: (p: string, encoding: BufferEncoding) => string;
  readonly accessSync?: (p: string, mode?: number) => void;
}

export interface ResolvedCommand {
  readonly command: string;
  readonly args: readonly string[];
}

export const WIN32_REQUIRED_ENV_KEYS: readonly string[] = [
  "SystemRoot",
  "COMSPEC",
  "PATHEXT",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
];

/**
 * Windows 下环境变量大小写不敏感（如 Path vs PATH），POSIX 下严格区分大小写。
 */
export function getEnvCaseInsensitive(
  key: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: PlatformKind = process.platform,
): string | undefined {
  if (platform !== "win32") {
    return env[key];
  }
  const direct = env[key];
  if (direct !== undefined) return direct;
  const upper = key.toUpperCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toUpperCase() === upper) return v;
  }
  return undefined;
}

/**
 * 返回基础白名单并在 Windows 下追加最小必需运行环境变量（按大小写不敏感去重）。
 */
export function getPlatformEnvAllowlist(
  baseAllowlist: readonly string[],
  platform: PlatformKind = process.platform,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (key: string) => {
    const norm = platform === "win32" ? key.toUpperCase() : key;
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(key);
    }
  };
  for (const k of baseAllowlist) add(k);
  if (platform === "win32") {
    for (const k of WIN32_REQUIRED_ENV_KEYS) add(k);
  }
  return out;
}

/**
 * 在 Windows 下为原生编译二进制补齐 `.exe` 后缀（若已带扩展名则保持不变）。
 */
export function resolveExecutableName(
  baseName: string,
  platform: PlatformKind = process.platform,
): string {
  if (platform !== "win32") return baseName;
  if (/\.(exe|cmd|bat|com)$/i.test(baseName)) return baseName;
  return `${baseName}.exe`;
}

/**
 * 解析 Python 虚拟环境解释器路径：
 * - win32: <venvDir>\Scripts\python.exe
 * - POSIX: <venvDir>/bin/python
 */
export function resolveVenvPython(
  venvDir: string,
  platform: PlatformKind = process.platform,
): string {
  const p = platform === "win32" ? path.win32 : path.posix;
  return platform === "win32"
    ? p.join(venvDir, "Scripts", "python.exe")
    : p.join(venvDir, "bin", "python");
}

/**
 * 在 Windows 上安全解包 npm/pnpm/yarn 生成的 `.cmd` shim 为 `{ command: process.execPath, args: [jsEntry] }`，
 * 避免使用 `shell: true` 引入注入风险，同时规避 Node 22 直接 spawn `.cmd` 触发的 EINVAL (CVE-2024-27980)。
 */
export function unwrapWindowsCmdShim(
  shimPath: string,
  deps: Pick<PlatformRuntimeDeps, "existsSync" | "readFileSync"> = {},
): ResolvedCommand {
  const exists = deps.existsSync ?? fs.existsSync;
  const readFile = deps.readFileSync ?? fs.readFileSync;
  if (!/\.(cmd|bat)$/i.test(shimPath) || !exists(shimPath)) {
    return { command: shimPath, args: [] };
  }
  try {
    const content = readFile(shimPath, "utf8");
    const match =
      /"(?:%~dp0|%dp0%)\\?([^"\r\n]+\.(?:c|m)?js)"/i.exec(content) ??
      /"(?:%~dp0|%dp0%)\\?([^"\r\n]+)"\s+%\*/i.exec(content);
    if (match?.[1]) {
      const rel = match[1].replace(/^[/\\]+/, "");
      const target = path.win32.resolve(path.win32.dirname(shimPath), rel);
      if (/\.(?:c|m)?js$/i.test(target) && exists(target)) {
        return { command: process.execPath, args: [target] };
      }
    }
  } catch {
    // 非标准 shim：交回调用方决定处理方式
  }
  return { command: shimPath, args: [] };
}

/**
 * 跨平台解析外部工具命令（支持 env 覆盖、extraDirs、PATH + PATHEXT 以及 Windows `.cmd` 安全解包）。
 */
export function resolveToolCommand(
  candidates: readonly string[],
  options: {
    readonly envOverrideKey?: string;
    readonly extraDirs?: readonly string[];
    readonly unwrapCmdShim?: boolean;
  } & PlatformRuntimeDeps = {},
): ResolvedCommand | undefined {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.existsSync ?? fs.existsSync;
  const access = options.accessSync ?? fs.accessSync;
  const p = platform === "win32" ? path.win32 : path.posix;
  const delimiter = platform === "win32" ? ";" : ":";

  if (options.envOverrideKey) {
    const override = getEnvCaseInsensitive(options.envOverrideKey, env, platform)?.trim();
    if (override) {
      if (!exists(override)) return undefined;
      return options.unwrapCmdShim !== false && platform === "win32"
        ? unwrapWindowsCmdShim(override, options)
        : { command: override, args: [] };
    }
  }

  const pathext =
    platform === "win32"
      ? (getEnvCaseInsensitive("PATHEXT", env, platform) ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean)
      : [""];
  const extList =
    platform === "win32"
      ? [...new Set([".exe", ".cmd", ".bat", ...pathext, ""])]
      : [""];

  const pathEnv = getEnvCaseInsensitive("PATH", env, platform) ?? "";
  const searchDirs = [
    ...(options.extraDirs ?? []),
    ...pathEnv.split(delimiter).filter(Boolean),
  ];

  for (const name of candidates) {
    if (name.includes("/") || name.includes("\\")) {
      if (exists(name)) {
        return options.unwrapCmdShim !== false && platform === "win32"
          ? unwrapWindowsCmdShim(name, options)
          : { command: name, args: [] };
      }
      continue;
    }
    const hasExt = platform === "win32" && /\.[a-z0-9]+$/i.test(name);
    const exts = hasExt ? [""] : extList;
    for (const dir of searchDirs) {
      for (const ext of exts) {
        const full = p.join(dir, `${name}${ext}`);
        try {
          if (platform === "win32") {
            if (!exists(full)) continue;
            return options.unwrapCmdShim !== false
              ? unwrapWindowsCmdShim(full, options)
              : { command: full, args: [] };
          }
          access(full, fs.constants.X_OK);
          return { command: full, args: [] };
        } catch {
          // 继续查找下一候选路径
        }
      }
    }
  }
  return undefined;
}

/**
 * 仅返回工具可执行文件路径的便捷封装。
 */
export function resolveToolBinary(
  candidates: readonly string[],
  options: {
    readonly envOverrideKey?: string;
    readonly extraDirs?: readonly string[];
    readonly unwrapCmdShim?: boolean;
  } & PlatformRuntimeDeps = {},
): string | undefined {
  return resolveToolCommand(candidates, options)?.command;
}

/**
 * 跨平台解析 Python 解释器：
 * 1. 优先环境变量覆盖（默认 SPEC2AGENT_PYTHON_BIN）
 * 2. win32: PATH 上依次查找 python.exe -> py.exe (-3) -> python3.exe，兜底 `python`
 * 3. POSIX: `python3`
 */
export function resolvePythonBin(
  envKey = "SPEC2AGENT_PYTHON_BIN",
  deps: PlatformRuntimeDeps = {},
): ResolvedCommand {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const override = getEnvCaseInsensitive(envKey, env, platform)?.trim();
  if (override) {
    return { command: override, args: [] };
  }
  if (platform === "win32") {
    const py = resolveToolCommand(["python"], { ...deps, unwrapCmdShim: false });
    if (py) return py;
    const launcher = resolveToolCommand(["py"], { ...deps, unwrapCmdShim: false });
    if (launcher) return { command: launcher.command, args: ["-3"] };
    const py3 = resolveToolCommand(["python3"], { ...deps, unwrapCmdShim: false });
    if (py3) return py3;
    return { command: "python", args: [] };
  }
  return { command: "python3", args: [] };
}

/**
 * 生成跨平台的脚本安装/构建提示，替代写死的 `Run scripts/xxx.sh`。
 */
export function formatCrossPlatformHint(
  scriptBaseName: string,
  detail?: string,
  platform: PlatformKind = process.platform,
): string {
  const base = scriptBaseName.replace(/\.sh$/i, "").replace(/^scripts[\\/]/, "");
  const cmd =
    platform === "win32"
      ? `powershell -File scripts\\${base}.ps1 (or run scripts/${base}.sh via WSL/Git Bash)`
      : `scripts/${base}.sh`;
  return detail ? `Run ${cmd}; ${detail}` : `Run ${cmd}`;
}
