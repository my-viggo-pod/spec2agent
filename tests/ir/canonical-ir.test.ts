import { describe, expect, it } from "vitest";
import { WireError } from "../../src/core/exit-codes.js";
import { validateApiSpecIR } from "../../src/ir/api-spec-ir.js";
import { validateCallGraphIR } from "../../src/ir/call-graph-ir.js";
import { validateDocumentIR } from "../../src/ir/document-ir.js";
import { computeContentHash } from "../../src/ir/hash.js";

const BASE_PROVENANCE = {
  artifactId: "doc-1",
  sourcePath: "specs/users.pdf",
  contentHash: computeContentHash("sample-content"),
  producer: "spec2agent/test",
  producedAt: "2026-12-17T12:00:00Z",
  pageOrLineRef: "p.1",
};

describe("Canonical IR schemas (DocumentIR, ApiSpecIR, CallGraphIR)", () => {
  it("validates scanned PDF DocumentIR with OCR provenance and rejects missing PDF metadata", () => {
    const validPdf = {
      docId: "pdf-1",
      sourceFormat: "pdf",
      classification: "scanned",
      classifyLatencyMs: 24,
      pages: [
        {
          pageNumber: 1,
          text: "GET /v1/users",
          ocrApplied: true,
          ocrEngine: "paddleocr",
          confidence: 0.94,
          encodingDamaged: false,
        },
      ],
      sections: [
        { id: "sec-1", title: "Users API", level: 1, content: "GET /v1/users" },
      ],
      provenance: BASE_PROVENANCE,
    };

    expect(validateDocumentIR(validPdf).docId).toBe("pdf-1");

    // PDF 缺少 classifyLatencyMs 与 pages 必须报错
    expect(() =>
      validateDocumentIR({
        docId: "pdf-bad",
        sourceFormat: "pdf",
        classification: "text",
        sections: [],
        provenance: BASE_PROVENANCE,
      }),
    ).toThrow(WireError);

    // ocrApplied=true 但 ocrEngine 为空时必须报错
    expect(() =>
      validateDocumentIR({
        ...validPdf,
        pages: [{ ...validPdf.pages[0]!, ocrEngine: "  " }],
      }),
    ).toThrow(WireError);
  });

  it("validates non-PDF DocumentIR cleanly without PDF-only OCR/latency fields", () => {
    const markdownDoc = {
      docId: "md-1",
      sourceFormat: "markdown",
      classification: "structured",
      sections: [{ id: "s1", title: "Intro", level: 1, content: "Hello" }],
      provenance: { ...BASE_PROVENANCE, sourcePath: "docs/intro.md" },
    };

    const validated = validateDocumentIR(markdownDoc);
    expect(validated.pages).toBeUndefined();
    expect(validated.classifyLatencyMs).toBeUndefined();

    // 非 PDF 若主动携带 pages 且 ocrApplied=true 但 ocrEngine 为空，同样应被拒绝
    expect(() =>
      validateDocumentIR({
        ...markdownDoc,
        pages: [
          {
            pageNumber: 1,
            text: "img",
            ocrApplied: true,
            ocrEngine: "",
            confidence: 0.8,
            encodingDamaged: false,
          },
        ],
      }),
    ).toThrow(WireError);

    // 重复 pageNumber 拒绝
    expect(() =>
      validateDocumentIR({
        ...markdownDoc,
        pages: [
          {
            pageNumber: 1,
            text: "p1",
            ocrApplied: false,
            confidence: 1,
            encodingDamaged: false,
          },
          {
            pageNumber: 1,
            text: "p1-dup",
            ocrApplied: false,
            confidence: 1,
            encodingDamaged: false,
          },
        ],
      }),
    ).toThrow(WireError);
  });

  it("validates ApiSpecIR with OpenAPI 3.0.3 PathItem fields and call-graph extensions", () => {
    const spec = {
      openapi: "3.0.3",
      info: {
        title: "Users Service",
        version: "1.0.0",
        "x-provenance": BASE_PROVENANCE,
      },
      paths: {
        "/users/{id}": {
          summary: "User item operations",
          parameters: [{ name: "id", in: "path", required: true }],
          get: {
            operationId: "getUser",
            summary: "Fetch user",
            responses: { "200": { description: "OK" } },
            "x-callers": ["OrderService.createOrder"],
            "x-callees": ["UserRepo.findById"],
            "x-source-ref": "src/routes/users.ts:42",
          },
        },
      },
    };

    const parsed = validateApiSpecIR(spec);
    expect(parsed.openapi).toBe("3.0.3");
    expect(parsed.paths["/users/{id}"]!.summary).toBe("User item operations");
    expect(parsed.paths["/users/{id}"]!.get!["x-callers"]).toEqual([
      "OrderService.createOrder",
    ]);
    expect(parsed.info["x-provenance"]?.artifactId).toBe("doc-1");

    expect(() =>
      validateApiSpecIR({ ...spec, openapi: "3.1.0" }),
    ).toThrowError(/INVALID_INPUT|validation failed/);
    expect(() =>
      validateApiSpecIR({
        ...spec,
        paths: { "users/{id}": spec.paths["/users/{id}"]! },
      }),
    ).toThrow(WireError);
  });

  it("validates CallGraphIR and rejects invalid edge type, duplicate node id, or dangling edges", () => {
    const graph = {
      nodes: [
        {
          id: "n1",
          qualifiedName: "UserController.get",
          kind: "method",
          file: "src/users.ts",
          line: 10,
          signature: "get(id: string): Promise<User>",
        },
        {
          id: "n2",
          qualifiedName: "UserRepo.find",
          kind: "method",
          file: "src/repo.ts",
          line: 22,
          signature: "find(id: string): Promise<User>",
        },
      ],
      edges: [{ from: "n1", to: "n2", type: "CALLS" }],
      provenance: BASE_PROVENANCE,
    };

    expect(validateCallGraphIR(graph).edges).toHaveLength(1);

    try {
      validateCallGraphIR({
        ...graph,
        edges: [{ from: "n1", to: "n2", type: "UNKNOWN_EDGE" }],
      });
      expect.unreachable("should reject invalid edge type");
    } catch (err) {
      expect(err).toBeInstanceOf(WireError);
      expect((err as WireError).code).toBe("INVALID_INPUT");
      expect((err as WireError).exitCode).toBe(2);
    }

    // 重复 node id 与悬空边必须被拒绝
    expect(() =>
      validateCallGraphIR({
        ...graph,
        nodes: [graph.nodes[0]!, graph.nodes[0]!],
      }),
    ).toThrow(WireError);

    expect(() =>
      validateCallGraphIR({
        ...graph,
        edges: [{ from: "n1", to: "missing-node", type: "CALLS" }],
      }),
    ).toThrow(WireError);
  });
});
