import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDefaultDispatcher } from "../../src/cli/main.js";
import { WireError } from "../../src/core/exit-codes.js";
import { extractGoAst } from "../../src/ingestion/code-intel/go-ast-extractor.js";
import { extractPythonAst } from "../../src/ingestion/code-intel/python-ast-extractor.js";
import { PaddleOcrSubprocessBackend } from "../../src/ingestion/doc-parser/ocr/paddle-ocr-backend.js";
import { MarkItDownParserStrategy } from "../../src/ingestion/doc-parser/parsers/markitdown-parser.js";
import { PdfInspectorParserStrategy } from "../../src/ingestion/doc-parser/parsers/pdf-inspector-parser.js";
import type { OcrBackend } from "../../src/ingestion/doc-parser/types.js";
import {
  SubprocessRunner,
  type SubprocessOptions,
  type SubprocessResult,
} from "../../src/runtime/subprocess-runner.js";

function makeStubRunner(
  handler: (opts: SubprocessOptions, callIndex: number) => Promise<SubprocessResult> | SubprocessResult,
): SubprocessRunner {
  let idx = 0;
  return {
    async run(opts: SubprocessOptions): Promise<SubprocessResult> {
      const current = idx;
      idx += 1;
      return handler(opts, current);
    },
  } as unknown as SubprocessRunner;
}

function okSub(stdout: string, durationMs = 2): SubprocessResult {
  return { exitCode: 0, signal: null, stdout, stderr: "", durationMs };
}

function failSub(exitCode: number, stderr: string, durationMs = 2): SubprocessResult {
  return { exitCode, signal: null, stdout: "", stderr, durationMs };
}

describe("F-21 P1 Worker & Parser Edge Cases", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-f21-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe("PaddleOcrSubprocessBackend", () => {
    it("short-circuits empty page requests without spawning subprocess", async () => {
      let called = false;
      const runner = makeStubRunner(() => {
        called = true;
        return okSub("{}", 1);
      });
      const backend = new PaddleOcrSubprocessBackend({ runner, command: "fake-ocr" });
      const res = await backend.recognizePages({ pdfPath: path.join(tmpDir, "a.pdf"), workdir: tmpDir, pages: [] });
      expect(res).toEqual([]);
      expect(called).toBe(false);
    });

    it("throws PARSE_FAILED on malformed JSON, missing pages array, and non-zero exit", async () => {
      const malformed = new PaddleOcrSubprocessBackend({
        command: "fake-ocr",
        runner: makeStubRunner(() => okSub("{not-json")),
      });
      await expect(
        malformed.recognizePages({ pdfPath: path.join(tmpDir, "a.pdf"), workdir: tmpDir, pages: [1] }),
      ).rejects.toMatchObject({ code: "PARSE_FAILED" });

      const missingPages = new PaddleOcrSubprocessBackend({
        command: "fake-ocr",
        runner: makeStubRunner(() => okSub(JSON.stringify({ engine: "paddle" }))),
      });
      await expect(
        missingPages.recognizePages({ pdfPath: path.join(tmpDir, "a.pdf"), workdir: tmpDir, pages: [1] }),
      ).rejects.toMatchObject({ code: "PARSE_FAILED" });

      const nonZero = new PaddleOcrSubprocessBackend({
        command: "fake-ocr",
        runner: makeStubRunner(() => failSub(1, "paddle crash")),
      });
      await expect(
        nonZero.recognizePages({ pdfPath: path.join(tmpDir, "a.pdf"), workdir: tmpDir, pages: [1] }),
      ).rejects.toMatchObject({ code: "PARSE_FAILED" });
    });

    it("propagates WORKER_TIMEOUT errors and clamps out-of-range/non-finite confidence to [0, 1]", async () => {
      const timedOut = new PaddleOcrSubprocessBackend({
        command: "fake-ocr",
        runner: makeStubRunner(() => {
          throw new WireError("WORKER_TIMEOUT", "OCR subprocess timed out");
        }),
      });
      await expect(
        timedOut.recognizePages({ pdfPath: path.join(tmpDir, "a.pdf"), workdir: tmpDir, pages: [1] }),
      ).rejects.toMatchObject({ code: "WORKER_TIMEOUT" });

      const clamped = new PaddleOcrSubprocessBackend({
        command: "fake-ocr",
        runner: makeStubRunner(() =>
          okSub(
            JSON.stringify({
              engine: "custom-paddle",
              pages: [
                { pageNumber: 1, text: "low", confidence: -0.4 },
                { pageNumber: 2, text: "high", confidence: 1.8 },
                { pageNumber: 3, text: "fallback", confidence: "bad" },
              ],
            }),
            5,
          ),
        ),
      });
      const pages = await clamped.recognizePages({
        pdfPath: path.join(tmpDir, "a.pdf"),
        workdir: tmpDir,
        pages: [1, 2, 3],
      });
      expect(pages.map((p) => p.confidence)).toEqual([0, 1, 0.85]);
      expect(pages.every((p) => p.engine === "custom-paddle")).toBe(true);
    });
  });

  describe("PdfInspectorParserStrategy", () => {
    it("throws PARSE_FAILED on malformed detect-pdf or pdf2md JSON and propagates WORKER_TIMEOUT", async () => {
      const pdfFile = path.join(tmpDir, "sample.pdf");
      await fs.writeFile(pdfFile, "%PDF-1.4\n%%EOF\n", "utf8");

      const badDetect = new PdfInspectorParserStrategy(makeStubRunner(() => okSub("not-json", 4)));
      await expect(
        badDetect.parse({
          inputPath: pdfFile,
          workdir: tmpDir,
          detectedFormat: "pdf",
          ocrMode: "auto",
        }),
      ).rejects.toMatchObject({ code: "PARSE_FAILED" });

      const badPdf2md = new PdfInspectorParserStrategy(
        makeStubRunner((_opts, callIdx) =>
          callIdx === 0
            ? okSub(JSON.stringify({ pdf_type: "text_based", page_count: 1, confidence: 0.99 }), 3)
            : okSub("{broken", 4),
        ),
      );
      await expect(
        badPdf2md.parse({
          inputPath: pdfFile,
          workdir: tmpDir,
          detectedFormat: "pdf",
          ocrMode: "auto",
        }),
      ).rejects.toMatchObject({ code: "PARSE_FAILED" });

      const timeoutStrategy = new PdfInspectorParserStrategy(
        makeStubRunner(() => {
          throw new WireError("WORKER_TIMEOUT", "detect-pdf timed out");
        }),
      );
      await expect(
        timeoutStrategy.parse({
          inputPath: pdfFile,
          workdir: tmpDir,
          detectedFormat: "pdf",
          ocrMode: "auto",
        }),
      ).rejects.toMatchObject({ code: "WORKER_TIMEOUT" });
    });

    it("clamps detect confidence, routes encoding-damaged pages to OCR in auto mode, and skips OCR in off mode", async () => {
      const pdfFile = path.join(tmpDir, "mixed.pdf");
      await fs.writeFile(pdfFile, "%PDF-1.4\n%%EOF\n", "utf8");

      const runner = makeStubRunner((_opts, callIdx) => {
        if (callIdx % 2 === 0) {
          return okSub(
            JSON.stringify({
              pdf_type: "mixed",
              page_count: 2,
              confidence: 2.5,
              pages_needing_ocr: [2],
              ocr_reasons_by_page: [{ page: 2, reasons: ["ToUnicode CMap gap"] }],
            }),
            12,
          );
        }
        return okSub(
          JSON.stringify({
            pdf_type: "mixed",
            page_count: 2,
            has_text: true,
            has_encoding_issues: true,
            markdown: "<!-- Page 1 -->\n# API Intro\nClean text\n<!-- Page 2 -->\nGarbled",
          }),
          15,
        );
      });

      const ocrCalls: number[][] = [];
      const stubOcr: OcrBackend = {
        engineName: "stub-ocr",
        async recognizePages(req) {
          ocrCalls.push([...req.pages]);
          return req.pages.map((p) => ({
            pageNumber: p,
            text: `## OCR Page ${p}\nGET /v1/items`,
            confidence: 0.92,
            engine: "stub-ocr",
          }));
        },
      };

      const strategy = new PdfInspectorParserStrategy(runner, stubOcr);
      const autoRes = await strategy.parse({
        inputPath: pdfFile,
        workdir: tmpDir,
        detectedFormat: "pdf",
        ocrMode: "auto",
      });
      expect(ocrCalls).toEqual([[2]]);
      expect(autoRes.document.pages?.[0]?.confidence).toBe(1);
      expect(autoRes.document.pages?.[0]?.ocrApplied).toBe(false);
      expect(autoRes.document.pages?.[1]?.ocrApplied).toBe(true);
      expect(autoRes.document.pages?.[1]?.encodingDamaged).toBe(true);

      const offRes = await strategy.parse({
        inputPath: pdfFile,
        workdir: tmpDir,
        detectedFormat: "pdf",
        ocrMode: "off",
      });
      expect(ocrCalls).toHaveLength(1);
      expect(offRes.document.pages?.[1]?.ocrApplied).toBe(false);
    });
  });

  describe("MarkItDownParserStrategy", () => {
    it("routes YouTube URL via stdin, sets sourceUri, and strips OPENAI_API_KEY from envAllowlist", async () => {
      const capturedOpts: SubprocessOptions[] = [];
      const stubRunner = makeStubRunner((opts) => {
        capturedOpts.push(opts);
        return okSub(JSON.stringify({ markdown: "# Video Transcript\nGET /v1/videos" }), 8);
      });

      const ytUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
      const strategy = new MarkItDownParserStrategy(stubRunner);
      const out = await strategy.parse({
        inputPath: "",
        sourceUrl: ytUrl,
        workdir: tmpDir,
        detectedFormat: "youtube",
        ocrMode: "off",
      });

      expect(capturedOpts).toHaveLength(1);
      expect(JSON.parse(String(capturedOpts[0]!.stdin ?? "{}"))).toEqual({ input: ytUrl });
      expect(capturedOpts[0]!.envAllowlist).not.toContain("OPENAI_API_KEY");
      expect(capturedOpts[0]!.envAllowlist).not.toContain("ANTHROPIC_API_KEY");
      expect(out.document.sourceFormat).toBe("youtube");
      expect(out.document.provenance.sourceUri).toBe(ytUrl);
      expect(out.markdown).toContain("Video Transcript");
    });

    it.skipIf(process.platform === "win32")("strips OPENAI_API_KEY in real subprocess execution via SubprocessRunner allowlist", async () => {
      const prevOpenAi = process.env.OPENAI_API_KEY;
      const prevPython = process.env.SPEC2AGENT_MARKITDOWN_PYTHON;
      const fakePython = path.join(tmpDir, "echo-env.sh");
      await fs.writeFile(
        fakePython,
        [
          "#!/usr/bin/env sh",
          'if [ -n "$OPENAI_API_KEY" ]; then echo "LEAKED" >&2; exit 9; fi',
          'printf \'{"markdown":"# Clean Env"}\'',
        ].join("\n"),
        { mode: 0o755 },
      );
      process.env.OPENAI_API_KEY = "sk-secret-must-be-stripped-12345";
      process.env.SPEC2AGENT_MARKITDOWN_PYTHON = fakePython;
      try {
        const strategy = new MarkItDownParserStrategy(new SubprocessRunner());
        const out = await strategy.parse({
          inputPath: "",
          sourceUrl: "https://youtu.be/abc12345678",
          workdir: tmpDir,
          detectedFormat: "youtube",
          ocrMode: "off",
        });
        expect(out.markdown).toBe("# Clean Env");
      } finally {
        if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = prevOpenAi;
        if (prevPython === undefined) delete process.env.SPEC2AGENT_MARKITDOWN_PYTHON;
        else process.env.SPEC2AGENT_MARKITDOWN_PYTHON = prevPython;
      }
    });
  });

  describe("Python & Go AST Edge Cases + read-code --out", () => {
    it("extracts Python Union/Literal schemas and returns PARSE_FAILED on syntax errors", async () => {
      const validPy = path.join(tmpDir, "types_api.py");
      await fs.writeFile(
        validPy,
        [
          "from typing import Literal, Union",
          "",
          'def update_job(job_id: Union[int, str], status: Literal["active", "paused"], note: Union[str, None] = None) -> Literal["ok", "err"]:',
          '    """Update job state."""',
          '    return "ok"',
        ].join("\n"),
        "utf8",
      );

      const res = await extractPythonAst(validPy, tmpDir);
      const fn = res.symbols.find((s) => s.name === "update_job");
      expect(fn).toBeDefined();
      expect(fn?.parameters.find((p) => p.name === "job_id")?.schema).toEqual({
        oneOf: [{ type: "integer" }, { type: "string" }],
      });
      expect(fn?.parameters.find((p) => p.name === "status")?.schema).toEqual({
        enum: ["active", "paused"],
      });
      expect(fn?.parameters.find((p) => p.name === "note")?.schema).toEqual({
        type: "string",
        nullable: true,
      });
      expect(fn?.returnSchema).toEqual({ enum: ["ok", "err"] });

      const brokenPy = path.join(tmpDir, "broken.py");
      await fs.writeFile(brokenPy, "def broken(:\n    pass\n", "utf8");
      await expect(extractPythonAst(brokenPy, tmpDir)).rejects.toMatchObject({
        code: "PARSE_FAILED",
      });
    });

    it("extracts Go pointer receiver methods, rejects syntax errors, and writes OpenAPI via read-code --out", async () => {
      const goDir = path.join(tmpDir, "go-svc");
      await fs.mkdir(goDir, { recursive: true });
      const validGo = path.join(goDir, "orders.go");
      await fs.writeFile(
        validGo,
        [
          "package orders",
          "",
          "type Order struct {",
          '  ID string `json:"id"`',
          "}",
          "",
          "type OrderService struct{}",
          "",
          "// CreateOrder creates an order on pointer receiver",
          "func (s *OrderService) CreateOrder(id string) (*Order, error) {",
          "  return &Order{ID: id}, nil",
          "}",
        ].join("\n"),
        "utf8",
      );

      const res = await extractGoAst(validGo, tmpDir);
      const method = res.symbols.find((s) => s.name === "CreateOrder");
      expect(method).toBeDefined();
      expect(method?.kind).toBe("method");
      expect(method?.qualifiedName).toBe("orders.OrderService.CreateOrder");
      expect(method?.signature).toContain("(OrderService)");
      expect(method?.returnSchema).toMatchObject({
        $ref: "#/components/schemas/Order",
        nullable: true,
      });

      const brokenGo = path.join(tmpDir, "broken.go");
      await fs.writeFile(brokenGo, "package broken\nfunc Bad( {\n", "utf8");
      await expect(extractGoAst(brokenGo, tmpDir)).rejects.toMatchObject({
        code: "PARSE_FAILED",
      });

      // 验证 read-code --out <file> 直接写出单文件 OpenAPI
      const outFile = path.join(tmpDir, "out/orders.openapi.json");
      const dispatcher = createDefaultDispatcher();
      const outcome = await dispatcher.dispatch([
        "--workdir",
        tmpDir,
        "read-code",
        "--entry",
        validGo,
        "--lang",
        "go",
        "--emit",
        "openapi",
        "--out",
        outFile,
        "--json",
      ]);
      expect(outcome.exitCode).toBe(0);
      const written = JSON.parse(await fs.readFile(outFile, "utf8")) as {
        openapi: string;
        components?: { schemas?: Record<string, unknown> };
      };
      expect(written.openapi).toBe("3.0.3");
      expect(written.components?.schemas?.Order).toBeDefined();
    }, 60_000);
  });
});
