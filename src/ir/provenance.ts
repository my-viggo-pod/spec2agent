import { z } from "zod";
import { WireError } from "../cli/exit-codes.js";

/**
 * 溯源信封 Schema：贯穿全部 Canonical IR 产物的不可变源锚点
 */
export const ProvenanceEnvelopeSchema = z.object({
  artifactId: z.string().min(1),
  sourcePath: z.string().min(1),
  contentHash: z.string().regex(/^sha256:[a-f0-9]{64}$/, {
    message: "contentHash must match sha256:<64-hex>",
  }),
  producer: z.string().min(1),
  producedAt: z.iso.datetime({ offset: true }),
  pageOrLineRef: z.string().min(1),
});

export type ProvenanceEnvelope = z.infer<typeof ProvenanceEnvelopeSchema>;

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

export function validateProvenanceEnvelope(input: unknown): ProvenanceEnvelope {
  return validateSchema(ProvenanceEnvelopeSchema, input, "ProvenanceEnvelope");
}
