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
 * 为导出的 DocumentIR JSON Schema 补全 PDF/OCR 条件必填约束，
 * 避免 Zod .superRefine 被 JSON Schema 序列化器跳过导致跨语言 Worker 校验缺失
 */
function enrichDocumentIrJsonSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const properties = (schema.properties ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  const pagesProp = properties.pages;
  if (pagesProp && typeof pagesProp.items === "object" && pagesProp.items !== null) {
    const pageItem = pagesProp.items as Record<string, unknown>;
    pageItem.allOf = [
      {
        if: {
          properties: { ocrApplied: { const: true } },
          required: ["ocrApplied"],
        },
        then: {
          required: ["ocrEngine"],
          properties: {
            ocrEngine: { type: "string", minLength: 1 },
          },
        },
      },
    ];
  }

  return {
    ...schema,
    allOf: [
      {
        if: {
          properties: { sourceFormat: { const: "pdf" } },
          required: ["sourceFormat"],
        },
        then: {
          required: ["classifyLatencyMs", "pages"],
          properties: {
            pages: { minItems: 1 },
          },
        },
      },
    ],
  };
}

/**
 * 导出 Canonical IR 的标准 JSON Schema，供跨语言 Worker（Go / Python / Rust）消费校验
 */
export function exportCanonicalIrJsonSchemas(): CanonicalIrJsonSchemas {
  const rawDocumentSchema = z.toJSONSchema(DocumentIRSchema, {
    unrepresentable: "any",
  }) as Record<string, unknown>;

  return {
    ProvenanceEnvelope: z.toJSONSchema(ProvenanceEnvelopeSchema, {
      unrepresentable: "any",
    }) as Record<string, unknown>,
    DocumentIR: enrichDocumentIrJsonSchema(rawDocumentSchema),
    ApiSpecIR: z.toJSONSchema(ApiSpecIRSchema, {
      unrepresentable: "any",
    }) as Record<string, unknown>,
    CallGraphIR: z.toJSONSchema(CallGraphIRSchema, {
      unrepresentable: "any",
    }) as Record<string, unknown>,
  };
}
