import { z } from "zod";
import { ProvenanceEnvelopeSchema, validateSchema } from "./provenance.js";

/**
 * 扩展 OpenAPI 3.0.3 Operation：保留 x-callers / x-callees / x-source-ref 调用链溯源字段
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
  })
  .loose();

export type ApiSpecOperation = z.infer<typeof ApiSpecOperationSchema>;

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
    paths: z.record(z.string(), z.record(z.string(), ApiSpecOperationSchema)),
    servers: z.array(z.unknown()).optional(),
    components: z.record(z.string(), z.unknown()).optional(),
    tags: z.array(z.unknown()).optional(),
  })
  .loose();

export type ApiSpecIR = z.infer<typeof ApiSpecIRSchema>;

export function validateApiSpecIR(input: unknown): ApiSpecIR {
  return validateSchema(ApiSpecIRSchema, input, "ApiSpecIR");
}
