import type { z } from "zod";
import { WireError } from "./exit-codes.js";

/**
 * 通用 Zod 校验辅助函数：校验失败统一抛出 INVALID_INPUT（退出码 2，不可重试）
 */
export function validateSchema<T>(
  schema: z.ZodType<T>,
  input: unknown,
  label: string,
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new WireError("INVALID_INPUT", `${label} validation failed: ${details}`, {
      hint: `Ensure the '${label}' payload satisfies canonical schema requirements`,
    });
  }
  return parsed.data;
}

/** 供 bridge-* 契约调用的语义别名 */
export const parseBridgeInput = validateSchema;
