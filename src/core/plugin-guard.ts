import { WireError } from "./exit-codes.js";

/** 全局调优参数 plugins.enabled_default = false（默认关闭，须显式 --use-plugins 启用） */
export const PLUGINS_ENABLED_DEFAULT = false;

const SAFE_STORE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

/**
 * 强校验 --use-plugins 显式门禁：plugins.enabled_default = false
 */
export function assertPluginsEnabled(usePlugins: boolean, context: string): void {
  if (!usePlugins) {
    throw new WireError(
      "PERMISSION_DENIED",
      `Plugin loading is disabled by default (${context})`,
      {
        hint: "Pass --use-plugins to explicitly enable local plugin loading (plugins.enabled_default = false)",
      },
    );
  }
}

/**
 * 强校验输出目标 storeId，阻断路径穿越与非法文件名字符
 */
export function validateStoreId(storeId: string): string {
  const trimmed = storeId.trim();
  if (
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0")
  ) {
    throw new WireError(
      "PERMISSION_DENIED",
      `Path traversal or separator characters are not allowed in storeId '${storeId}'`,
      { hint: "Use an identifier matching /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/" },
    );
  }
  if (!SAFE_STORE_ID_RE.test(trimmed)) {
    throw new WireError(
      "INVALID_ARGUMENT",
      `Invalid storeId '${storeId}'. Expected /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/`,
    );
  }
  return trimmed;
}
