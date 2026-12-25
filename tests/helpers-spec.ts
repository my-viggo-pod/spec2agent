import fs from "node:fs";
import path from "node:path";

/**
 * 解析外部规格仓库根目录（仅通过 SPEC2AGENT_SPEC_ROOT 环境变量显式指定）。
 */
export function resolveSpecRoot(): string {
  return process.env.SPEC2AGENT_SPEC_ROOT?.trim() || "";
}

/**
 * 检查外部规格仓库是否已在当前环境配置并检出。
 * 未配置 SPEC2AGENT_SPEC_ROOT 时安全跳过 Spec-Code Parity 用例，避免 ENOENT 假失败。
 */
export function hasSpecRepo(): boolean {
  const root = resolveSpecRoot();
  if (!root) return false;
  return fs.existsSync(path.join(root, "openspec"));
}
