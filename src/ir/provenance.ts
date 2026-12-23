import { z } from "zod";
import { validateSchema } from "../core/schema-validation.js";

export { validateSchema };

/**
 * 溯源信封 Schema：贯穿全部 Canonical IR 产物的不可变源锚点
 */
export const ProvenanceEnvelopeSchema = z.strictObject({
  artifactId: z.string().min(1),
  sourcePath: z.string().min(1),
  contentHash: z.string().regex(/^sha256:[a-f0-9]{64}$/, {
    message: "contentHash must match sha256:<64-hex>",
  }),
  producer: z.string().min(1),
  producedAt: z.iso.datetime({ offset: true }),
  pageOrLineRef: z.string().min(1),
  // C10：网页/邮件等外部来源 URI 与本地原始快照路径
  sourceUri: z.string().min(1).optional(),
  snapshotPath: z.string().min(1).optional(),
});

export type ProvenanceEnvelope = z.infer<typeof ProvenanceEnvelopeSchema>;

export function validateProvenanceEnvelope(input: unknown): ProvenanceEnvelope {
  return validateSchema(ProvenanceEnvelopeSchema, input, "ProvenanceEnvelope");
}
