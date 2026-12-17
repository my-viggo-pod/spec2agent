import { createHash } from "node:crypto";
import { WireError } from "../core/exit-codes.js";

const MAX_CANONICAL_DEPTH = 128;

/**
 * 规范化 JSON 序列化：按字典序递归排列普通对象键名、跳过 undefined 属性，
 * 内置循环引用与最大递归深度保护以防栈溢出
 */
export function canonicalStringify(value: unknown): string {
  if (value === undefined) {
    throw new WireError("INVALID_INPUT", "Cannot canonicalize undefined value");
  }

  const seen = new WeakSet<object>();

  const normalize = (node: unknown, depth: number): unknown => {
    if (depth > MAX_CANONICAL_DEPTH) {
      throw new WireError(
        "INVALID_INPUT",
        `Canonical JSON depth exceeds maximum (${MAX_CANONICAL_DEPTH})`,
      );
    }
    if (node === null || typeof node !== "object") {
      return node;
    }
    if (node instanceof Date) {
      return node.toISOString();
    }
    if (seen.has(node)) {
      throw new WireError(
        "INVALID_INPUT",
        "Cannot canonicalize circular object reference",
      );
    }

    seen.add(node);
    try {
      if (Array.isArray(node)) {
        return node.map((item) => normalize(item, depth + 1));
      }
      const obj = node as Record<string, unknown>;
      const sortedKeys = Object.keys(obj).sort();
      const out: Record<string, unknown> = {};
      for (const key of sortedKeys) {
        const val = obj[key];
        if (val !== undefined) {
          out[key] = normalize(val, depth + 1);
        }
      }
      return out;
    } finally {
      seen.delete(node);
    }
  };

  return JSON.stringify(normalize(value, 0));
}

/**
 * 计算确定性 SHA-256 内容摘要（格式：sha256:<64位小写十六进制>）
 */
export function computeContentHash(value: unknown): `sha256:${string}` {
  if (value === undefined) {
    throw new WireError("INVALID_INPUT", "Cannot compute content hash of undefined");
  }
  const payload = typeof value === "string" ? value : canonicalStringify(value);
  const digest = createHash("sha256").update(payload, "utf8").digest("hex");
  return `sha256:${digest}`;
}
