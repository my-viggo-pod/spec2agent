import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

/**
 * 解析同级 api-forge-spec 仓库根目录（优先 SPEC2AGENT_SPEC_ROOT 环境变量，默认 ../api-forge-spec）。
 */
export function resolveSpecRoot(): string {
  return process.env.SPEC2AGENT_SPEC_ROOT?.trim() || path.resolve(REPO_ROOT, "../api-forge-spec");
}

/**
 * 检查同级 api-forge-spec 仓库是否已在当前环境检出。
 * 独立 CI 在未配置跨仓 token 时安全跳过 Spec-Code Parity 用例，避免 ENOENT 假失败。
 */
export function hasSpecRepo(): boolean {
  const root = resolveSpecRoot();
  return fs.existsSync(path.join(root, "openspec"));
}
