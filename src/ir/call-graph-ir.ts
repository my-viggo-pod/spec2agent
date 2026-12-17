import { z } from "zod";
import { validateSchema } from "../core/schema-validation.js";
import { ProvenanceEnvelopeSchema } from "./provenance.js";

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

export const CallGraphNodeSchema = z.strictObject({
  id: z.string().min(1),
  qualifiedName: z.string().min(1),
  kind: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().min(1),
  signature: z.string().min(1),
});

export type CallGraphNode = z.infer<typeof CallGraphNodeSchema>;

export const CallGraphEdgeSchema = z.strictObject({
  from: z.string().min(1),
  to: z.string().min(1),
  type: CallGraphEdgeTypeSchema,
});

export type CallGraphEdge = z.infer<typeof CallGraphEdgeSchema>;

/**
 * CallGraphIR Schema：结构化代码调用图与依赖关系中间表征
 */
export const CallGraphIRSchema = z
  .strictObject({
    nodes: z.array(CallGraphNodeSchema),
    edges: z.array(CallGraphEdgeSchema),
    provenance: ProvenanceEnvelopeSchema,
  })
  .superRefine((graph, ctx) => {
    const nodeIds = new Set<string>();
    for (let i = 0; i < graph.nodes.length; i += 1) {
      const node = graph.nodes[i]!;
      if (nodeIds.has(node.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["nodes", i, "id"],
          message: `Duplicate CallGraphIR node id '${node.id}'`,
        });
      }
      nodeIds.add(node.id);
    }

    for (let i = 0; i < graph.edges.length; i += 1) {
      const edge = graph.edges[i]!;
      if (!nodeIds.has(edge.from)) {
        ctx.addIssue({
          code: "custom",
          path: ["edges", i, "from"],
          message: `Dangling edge 'from' references unknown node '${edge.from}'`,
        });
      }
      if (!nodeIds.has(edge.to)) {
        ctx.addIssue({
          code: "custom",
          path: ["edges", i, "to"],
          message: `Dangling edge 'to' references unknown node '${edge.to}'`,
        });
      }
    }
  });

export type CallGraphIR = z.infer<typeof CallGraphIRSchema>;

export function validateCallGraphIR(input: unknown): CallGraphIR {
  return validateSchema(CallGraphIRSchema, input, "CallGraphIR");
}
