import { z } from "zod";
import { ApiSpecIRSchema } from "./api-spec-ir.js";
import { CallGraphIRSchema } from "./call-graph-ir.js";
import { DocumentIRSchema } from "./document-ir.js";
import { ProvenanceEnvelopeSchema } from "./provenance.js";

export interface CanonicalIrJsonSchemas {
  readonly ProvenanceEnvelope: Record<string, unknown>;
  readonly DocumentIR: Record<string, unknown>;
  readonly ApiSpecIR: Record<string, unknown>;
  readonly CallGraphIR: Record<string, unknown>;
}

/**
 * 导出 Canonical IR 的标准 JSON Schema，供跨语言 Worker（Go / Python / Rust）消费校验
 */
export function exportCanonicalIrJsonSchemas(): CanonicalIrJsonSchemas {
  return {
    ProvenanceEnvelope: z.toJSONSchema(ProvenanceEnvelopeSchema, {
      unrepresentable: "any",
    }) as Record<string, unknown>,
    DocumentIR: z.toJSONSchema(DocumentIRSchema, {
      unrepresentable: "any",
    }) as Record<string, unknown>,
    ApiSpecIR: z.toJSONSchema(ApiSpecIRSchema, {
      unrepresentable: "any",
    }) as Record<string, unknown>,
    CallGraphIR: z.toJSONSchema(CallGraphIRSchema, {
      unrepresentable: "any",
    }) as Record<string, unknown>,
  };
}
