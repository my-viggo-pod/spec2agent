import fs from "node:fs";
import path from "node:path";
import { WireError } from "./exit-codes.js";

const DEFAULT_MAX_SYMLINKS = 40;

function assertValidPathString(value: string, label: string): void {
  if (value.length === 0 || value.trim().length === 0) {
    throw new WireError("INVALID_INPUT", `Path '${label}' must not be empty`);
  }
  if (value.includes("\0")) {
    throw new WireError(
      "INVALID_INPUT",
      `Path '${label}' contains forbidden null byte`,
    );
  }
}

/**
 * 沿路径段逐级使用 lstatSync + readlinkSync 展开所有符号链接（包含悬空符号链接），
 * 避免 existsSync/statSync 对指向不存在外部目标的悬空链接失明而造成沙箱逃逸
 */
export function resolveRealPathWithSymlinks(
  absPath: string,
  maxSymlinks = DEFAULT_MAX_SYMLINKS,
): string {
  assertValidPathString(absPath, "targetPath");

  let cursorTarget = path.resolve(absPath);
  let linksFollowed = 0;

  while (true) {
    const parsedRoot = path.parse(cursorTarget).root;
    const segments = cursorTarget
      .slice(parsedRoot.length)
      .split(path.sep)
      .filter((seg) => seg.length > 0 && seg !== ".");

    let current = parsedRoot;
    let restarted = false;

    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i]!;
      const next = path.join(current, seg);

      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(next);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") {
          return path.resolve(current, ...segments.slice(i));
        }
        throw new WireError(
          "PERMISSION_DENIED",
          `Cannot inspect path '${next}': ${(err as Error).message}`,
          { cause: err },
        );
      }

      if (stat.isSymbolicLink()) {
        linksFollowed += 1;
        if (linksFollowed > maxSymlinks) {
          throw new WireError(
            "PERMISSION_DENIED",
            `Too many levels of symbolic links while resolving '${absPath}'`,
            { hint: "Remove cyclic or deeply nested symlinks inside --workdir" },
          );
        }

        let linkTarget: string;
        try {
          linkTarget = fs.readlinkSync(next);
        } catch (err) {
          throw new WireError(
            "PERMISSION_DENIED",
            `Cannot read symbolic link '${next}': ${(err as Error).message}`,
            { cause: err },
          );
        }

        const cleanTarget =
          process.platform === "win32" && /^\\\\\?\\[A-Za-z]:\\/.test(linkTarget)
            ? linkTarget.slice(4)
            : linkTarget;
        const resolvedLink = path.isAbsolute(cleanTarget)
          ? cleanTarget
          : path.resolve(current, cleanTarget);
        const remaining = segments.slice(i + 1);
        cursorTarget =
          remaining.length > 0
            ? path.resolve(resolvedLink, ...remaining)
            : path.resolve(resolvedLink);
        restarted = true;
        break;
      }

      current = next;
    }

    if (!restarted) {
      return current;
    }
  }
}

/**
 * 校验目标路径必须位于 workdir 边界之内（防悬空符号链接逃逸与空字节注入）
 * 返回规范化后的真实绝对路径以缩小 TOCTOU 窗口；越界立即抛出 PERMISSION_DENIED（退出码 8）
 */
/**
 * 在 Windows 下统一规范化盘符为大写（c:\... -> C:\...），POSIX 下保持原样。
 */
export function normalizeDriveLetter(
  p: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== "win32") return p;
  return /^[a-z]:[\\/]/.test(p) ? `${p[0]!.toUpperCase()}${p.slice(1)}` : p;
}

export function assertWithinWorkdir(
  workdir: string,
  targetPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  assertValidPathString(workdir, "workdir");
  assertValidPathString(targetPath, "targetPath");

  const isWin = platform === "win32";
  const pathImpl = isWin ? path.win32 : path.posix;
  const rootAbs = pathImpl.resolve(workdir);
  const candidateAbs = pathImpl.isAbsolute(targetPath)
    ? pathImpl.resolve(targetPath)
    : pathImpl.resolve(rootAbs, targetPath);

  const useHostSymlinkCheck = platform === process.platform;
  const realRoot = normalizeDriveLetter(
    useHostSymlinkCheck ? resolveRealPathWithSymlinks(rootAbs) : rootAbs,
    platform,
  );
  const realCandidate = normalizeDriveLetter(
    useHostSymlinkCheck ? resolveRealPathWithSymlinks(candidateAbs) : candidateAbs,
    platform,
  );

  const cmpRoot = isWin ? realRoot.toLowerCase() : realRoot;
  const cmpCandidate = isWin ? realCandidate.toLowerCase() : realCandidate;
  const relative = pathImpl.relative(cmpRoot, cmpCandidate);

  if (
    relative === ".." ||
    relative.startsWith(`..${pathImpl.sep}`) ||
    pathImpl.isAbsolute(relative)
  ) {
    throw new WireError(
      "PERMISSION_DENIED",
      `Target path '${targetPath}' escapes configured --workdir boundary`,
      {
        hint: "Keep all input and output paths inside the configured --workdir directory",
      },
    );
  }

  return realCandidate;
}
