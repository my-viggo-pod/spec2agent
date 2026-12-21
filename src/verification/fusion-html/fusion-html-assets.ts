import fsSync from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

export interface FusionHtmlAssets {
  readonly scalarJs?: string;
  readonly scalarCss?: string;
  readonly markmapJs?: string;
  readonly d3Js?: string;
}

let cachedAssets: FusionHtmlAssets | null | undefined;

function resolvePackageDir(pkgName: string): string | undefined {
  try {
    return path.dirname(require.resolve(`${pkgName}/package.json`));
  } catch {
    // Fallback when package.json is not listed in package exports
  }
  try {
    let dir = path.dirname(require.resolve(pkgName));
    for (let i = 0; i < 6; i += 1) {
      const candidate = path.join(dir, "package.json");
      if (fsSync.existsSync(candidate)) {
        try {
          const parsed = JSON.parse(fsSync.readFileSync(candidate, "utf8")) as { name?: string };
          if (parsed.name === pkgName) return dir;
        } catch {
          // ignore malformed package.json
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // Fallback to walking node_modules upward from current module and cwd
  }
  const startDirs = [path.dirname(fileURLToPath(import.meta.url)), process.cwd()];
  for (const start of startDirs) {
    let dir = start;
    for (let i = 0; i < 8; i += 1) {
      const candidate = path.join(dir, "node_modules", pkgName);
      if (fsSync.existsSync(path.join(candidate, "package.json"))) {
        return candidate;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return undefined;
}

function readPackageFile(pkgName: string, relPaths: readonly string[]): string | undefined {
  const pkgDir = resolvePackageDir(pkgName);
  if (!pkgDir) return undefined;
  for (const rel of relPaths) {
    const full = path.join(pkgDir, rel);
    if (fsSync.existsSync(full)) {
      return fsSync.readFileSync(full, "utf8");
    }
  }
  return undefined;
}

/**
 * 从本地 node_modules 读取 Scalar 预构建浏览器资产（零网络、零 CDN）。
 * 优先加载完整的 `dist/style.css`（避免误用 221B `dist/styles/standalone.css` stub）。
 */
export function loadLocalFusionAssets(): FusionHtmlAssets | null {
  if (cachedAssets !== undefined) return cachedAssets;
  const scalarJs = readPackageFile("@scalar/api-reference", [
    "dist/browser/standalone.js",
    "dist/browser/standalone.esm.js",
  ]);
  if (!scalarJs) {
    cachedAssets = null;
    return null;
  }
  const scalarCss = readPackageFile("@scalar/api-reference", [
    "dist/style.css",
    "dist/styles/standalone.css",
  ]);
  cachedAssets = {
    scalarJs,
    ...(scalarCss ? { scalarCss } : {}),
  };
  return cachedAssets;
}

/**
 * 严格转义嵌入 <script> 的 JSON 载荷，防止 `</script>`、`<!--` 与 U+2028/U+2029 注入
 */
export function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * 防止内联第三方 JS 源码中的字面量 `</script` 提前闭合外层 <script> 标签
 */
export function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, "<\\/script");
}
