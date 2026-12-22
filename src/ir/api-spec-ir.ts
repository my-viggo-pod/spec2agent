import { z } from "zod";
import { validateSchema } from "../core/schema-validation.js";
import { ProvenanceEnvelopeSchema } from "./provenance.js";

/**
 * 融合端点来源归属：纯文档 / 纯代码 / 文档与代码融合
 */
export const ApiSpecSourceKindSchema = z.enum(["doc-only", "code-only", "fused"]);

export type ApiSpecSourceKind = z.infer<typeof ApiSpecSourceKindSchema>;

/**
 * 结构化 Doc-vs-Code 漂移严重度与明细项
 */
export const ApiSpecDriftSeveritySchema = z.enum(["breaking", "warning", "info"]);

export type ApiSpecDriftSeverity = z.infer<typeof ApiSpecDriftSeveritySchema>;

export const ApiSpecDriftItemSchema = z.object({
  kind: z.string().min(1),
  severity: ApiSpecDriftSeveritySchema,
  target: z.string().min(1),
  message: z.string().min(1),
});

export type ApiSpecDriftItem = z.infer<typeof ApiSpecDriftItemSchema>;

/**
 * 扩展 OpenAPI 3.0.3 Operation：保留 x-callers / x-callees / x-source-ref 及融合溯源与差异字段
 */
export const ApiSpecOperationSchema = z
  .object({
    operationId: z.string().min(1).optional(),
    summary: z.string().optional(),
    description: z.string().optional(),
    tags: z.array(z.string()).optional(),
    parameters: z.array(z.unknown()).optional(),
    requestBody: z.unknown().optional(),
    responses: z.record(z.string(), z.unknown()).optional(),
    "x-callers": z.array(z.string()).optional(),
    "x-callees": z.array(z.string()).optional(),
    "x-source-ref": z.string().min(1).optional(),
    "x-spec2agent-source": ApiSpecSourceKindSchema.optional(),
    "x-spec2agent-drift": z.array(z.string()).optional(),
    "x-spec2agent-drift-items": z.array(ApiSpecDriftItemSchema).optional(),
  })
  .loose();

export type ApiSpecOperation = z.infer<typeof ApiSpecOperationSchema>;

/**
 * OpenAPI 3.0.3 PathItem Schema：允许标准 PathItem 共享字段及全部 HTTP 方法 Operation
 */
export const ApiSpecPathItemSchema = z
  .object({
    $ref: z.string().min(1).optional(),
    summary: z.string().optional(),
    description: z.string().optional(),
    servers: z.array(z.unknown()).optional(),
    parameters: z.array(z.unknown()).optional(),
    get: ApiSpecOperationSchema.optional(),
    put: ApiSpecOperationSchema.optional(),
    post: ApiSpecOperationSchema.optional(),
    delete: ApiSpecOperationSchema.optional(),
    options: ApiSpecOperationSchema.optional(),
    head: ApiSpecOperationSchema.optional(),
    patch: ApiSpecOperationSchema.optional(),
    trace: ApiSpecOperationSchema.optional(),
  })
  .loose();

export type ApiSpecPathItem = z.infer<typeof ApiSpecPathItemSchema>;

export const ApiSpecInfoSchema = z
  .object({
    title: z.string().min(1),
    version: z.string().min(1),
    description: z.string().optional(),
    "x-provenance": ProvenanceEnvelopeSchema.optional(),
  })
  .loose();

/**
 * ApiSpecIR Schema：基于 OpenAPI 3.0.3 的标准化接口契约中间表征
 */
export const ApiSpecIRSchema = z
  .object({
    openapi: z.literal("3.0.3"),
    info: ApiSpecInfoSchema,
    paths: z.record(z.string(), ApiSpecPathItemSchema),
    servers: z.array(z.unknown()).optional(),
    components: z.record(z.string(), z.unknown()).optional(),
    tags: z.array(z.unknown()).optional(),
  })
  .loose()
  .superRefine((spec, ctx) => {
    for (const key of Object.keys(spec.paths)) {
      if (!key.startsWith("/")) {
        ctx.addIssue({
          code: "custom",
          path: ["paths", key],
          message: `OpenAPI path key '${key}' must start with '/'`,
        });
      }
    }
  });

export type ApiSpecIR = z.infer<typeof ApiSpecIRSchema>;

export function validateApiSpecIR(input: unknown): ApiSpecIR {
  return validateSchema(ApiSpecIRSchema, input, "ApiSpecIR");
}
