import { z } from "zod";
import { validateSchema } from "../core/schema-validation.js";
import { ProvenanceEnvelopeSchema } from "./provenance.js";

/**
 * 支持的多格式文档输入枚举（F1 本地 7 格式 + MarkItDown / 网页快照扩展）
 */
export const DocumentFormatSchema = z.enum([
  "pdf",
  "markdown",
  "html",
  "docx",
  "doc",
  "docm",
  "pptx",
  "ppt",
  "xlsx",
  "xls",
  "xlsm",
  "rtf",
  "odt",
  "ods",
  "odp",
  "epub",
  "csv",
  "yaml",
  "json",
  "openapi",
  "postman",
  "text",
  "audio",
  "zip",
  "webpage",
  "image",
  "msg",
  "ipynb",
  "xml",
  "youtube",
]);

export type DocumentFormat = z.infer<typeof DocumentFormatSchema>;

export const DocumentClassificationSchema = z.enum([
  "text",
  "scanned",
  "mixed",
  "structured",
  "unstructured",
]);

export const HttpMethodSchema = z.enum([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
  "TRACE",
]);

export const DocumentPageSchema = z.strictObject({
  pageNumber: z.number().int().min(1),
  text: z.string(),
  ocrApplied: z.boolean(),
  ocrEngine: z.string().optional(),
  confidence: z.number().min(0).max(1),
  encodingDamaged: z.boolean(),
});

export type DocumentPage = z.infer<typeof DocumentPageSchema>;

export const DocumentSectionSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string(),
  level: z.number().int().min(0),
  content: z.string(),
  pageOrLineRef: z.string().min(1).optional(),
});

export type DocumentSection = z.infer<typeof DocumentSectionSchema>;

export const ExtractedEndpointCandidateSchema = z.strictObject({
  method: HttpMethodSchema,
  path: z.string().min(1),
  summary: z.string().optional(),
  sourceRef: z.string().optional(),
});

/**
 * DocumentIR Schema：
 * 统一多格式解析输出，PDF 专属字段（classifyLatencyMs、pages）仅在 sourceFormat === "pdf" 时必填
 */
export const DocumentIRSchema = z
  .strictObject({
    docId: z.string().min(1),
    sourceFormat: DocumentFormatSchema,
    classification: DocumentClassificationSchema,
    classifyLatencyMs: z.number().nonnegative().optional(),
    pages: z.array(DocumentPageSchema).optional(),
    sections: z.array(DocumentSectionSchema),
    extractedEndpoints: z.array(ExtractedEndpointCandidateSchema).optional(),
    provenance: ProvenanceEnvelopeSchema,
  })
  .superRefine((doc, ctx) => {
    if (doc.sourceFormat === "pdf") {
      if (doc.classifyLatencyMs === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["classifyLatencyMs"],
          message: "classifyLatencyMs is required when sourceFormat is 'pdf'",
        });
      }
      if (!doc.pages || doc.pages.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["pages"],
          message: "non-empty pages[] is required when sourceFormat is 'pdf'",
        });
      }
    }

    if (doc.pages) {
      const seenPages = new Set<number>();
      for (let i = 0; i < doc.pages.length; i += 1) {
        const page = doc.pages[i]!;
        if (seenPages.has(page.pageNumber)) {
          ctx.addIssue({
            code: "custom",
            path: ["pages", i, "pageNumber"],
            message: `Duplicate pageNumber ${page.pageNumber}`,
          });
        }
        seenPages.add(page.pageNumber);

        if (page.ocrApplied && (!page.ocrEngine || page.ocrEngine.trim().length === 0)) {
          ctx.addIssue({
            code: "custom",
            path: ["pages", i, "ocrEngine"],
            message: "ocrEngine must be non-empty when ocrApplied is true",
          });
        }
      }
    }
  });

export type DocumentIR = z.infer<typeof DocumentIRSchema>;

export function validateDocumentIR(input: unknown): DocumentIR {
  return validateSchema(DocumentIRSchema, input, "DocumentIR");
}
