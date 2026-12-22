import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let cachedPackageRoot: string | undefined;

/**
 * 向上查找最近的 package.json 确定当前包根目录，避免各子模块硬编码 ../ 层级
 */
export function resolvePackageRoot(): string {
  if (cachedPackageRoot) {
    return cachedPackageRoot;
  }
  const startDir = path.dirname(fileURLToPath(import.meta.url));
  let current = startDir;
  for (let depth = 0; depth < 8; depth += 1) {
    if (fs.existsSync(path.join(current, "package.json"))) {
      cachedPackageRoot = current;
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  cachedPackageRoot = path.resolve(startDir, "../..");
  return cachedPackageRoot;
}
