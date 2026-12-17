import { z } from "zod";
import { ProvenanceEnvelopeSchema, validateSchema } from "./provenance.js";

/**
 * 调用图边关系合法枚举：严格对齐 foundation/ir-and-seams
 */
export const CallGraphEdgeTypeSchema = z.enum([
  "CALLS",
  "HANDLES",
  "HTTP_CALLS",
  "IMPLEMENTS",
  "DEPENDS_ON",
]);

export type CallGraphEdgeType = z.infer<typeof CallGraphEdgeTypeSchema>;

export const CallGraphNodeSchema = z.object({
  id: z.string().min(1),
  qualifiedName: z.string().min(1),
  kind: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().min(1),
  signature: z.string().min(1),
});

export type CallGraphNode = z.infer<typeof CallGraphNodeSchema>;

export const CallGraphEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  type: CallGraphEdgeTypeSchema,
});

export type CallGraphEdge = z.infer<typeof CallGraphEdgeSchema>;

/**
 * CallGraphIR Schema：结构化代码调用图与依赖关系中间表征
 */
export const CallGraphIRSchema = z.object({
  nodes: z.array(CallGraphNodeSchema),
  edges: z.array(CallGraphEdgeSchema),
  provenance: ProvenanceEnvelopeSchema,
});

export type CallGraphIR = z.infer<typeof CallGraphIRSchema>;

export function validateCallGraphIR(input: unknown): CallGraphIR {
  return validateSchema(CallGraphIRSchema, input, "CallGraphIR");
}
