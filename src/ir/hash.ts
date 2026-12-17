import { createHash } from "node:crypto";

/**
 * 规范化 JSON 序列化：按字典序递归排列普通对象键名、跳过 undefined 属性并保持数组顺序
 */
export function canonicalStringify(value: unknown): string {
  const normalize = (node: unknown): unknown => {
    if (node === null || typeof node !== "object") {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item) => normalize(item));
    }
    if (node instanceof Date) {
      return node.toISOString();
    }
    const obj = node as Record<string, unknown>;
    const sortedKeys = Object.keys(obj).sort();
    const out: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      const val = obj[key];
      if (val !== undefined) {
        out[key] = normalize(val);
      }
    }
    return out;
  };

  return JSON.stringify(normalize(value));
}

/**
 * 计算确定性 SHA-256 内容摘要（格式：sha256:<64位小写十六进制>）
 */
export function computeContentHash(value: unknown): `sha256:${string}` {
  const payload =
    typeof value === "string" ? value : canonicalStringify(value);
  const digest = createHash("sha256").update(payload, "utf8").digest("hex");
  return `sha256:${digest}`;
}
