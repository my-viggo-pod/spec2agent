import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";
import { runCli } from "../../src/cli/main.js";
import {
  createDefaultParserRegistry,
  runParsePipeline,
} from "../../src/ingestion/doc-parser/parse-pipeline.js";
import { PaddleOcrSubprocessBackend } from "../../src/ingestion/doc-parser/ocr/paddle-ocr-backend.js";
import {
  CORE_SUPPORTED_EXTENSIONS,
  detectDocumentFormat,
} from "../../src/ingestion/doc-parser/registry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const DETECT_PDF_BIN = path.join(REPO_ROOT, ".tools/bin/detect-pdf");
const PDF2MD_BIN = path.join(REPO_ROOT, ".tools/bin/pdf2md");
const hasPdfInspectorBins = fsSync.existsSync(DETECT_PDF_BIN) && fsSync.existsSync(PDF2MD_BIN);

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

/**
 * 构造最小规范单页/多页 PDF 字节流：支持文本流、无文本流(扫描页模拟)与损坏编码(Identity-H 缺 ToUnicode)
 */
function buildMinimalPdf(
  pagesSpec: ReadonlyArray<{
    readonly kind: "text" | "empty-scan" | "garbled-encoding";
    readonly lines?: readonly string[];
  }>,
): Buffer {
  const objects: string[] = [];
  // obj 1: Catalog, obj 2: Pages, obj 3: Helvetica font
  const pageObjIds: number[] = [];
  let nextObjId = 4;

  const pageBodyEntries: Array<{
    pageId: number;
    contentId: number;
    contentStream: string;
    extraFont?: string;
  }> = [];

  for (const spec of pagesSpec) {
    const pageId = nextObjId++;
    const contentId = nextObjId++;
    pageObjIds.push(pageId);

    let stream = "";
    let extraImage = false;
    if (spec.kind === "text") {
      const textLines = spec.lines ?? ["# Users API", "GET /v1/users List users"];
      const ops = textLines
        .map((line, idx) => `BT /F1 14 Tf 50 ${750 - idx * 24} Td (${line.replace(/[()\\]/g, "")}) Tj ET`)
        .join("\n");
      stream = ops;
    } else if (spec.kind === "empty-scan") {
      // 嵌入大尺寸 Image XObject 且无任何文字操作符，真实模拟扫描页触发 pdf-inspector 逐页 OCR 路由
      stream = "q 500 0 0 700 50 50 cm /Im1 Do Q";
      extraImage = true;
    } else {
      // 缺 ToUnicode 的未知字体与不可解码乱码控制符，模拟字体编码损坏页
      stream = "BT /FBroken 12 Tf 50 720 Td <000100020003000400050006> Tj ET";
    }

    pageBodyEntries.push({
      pageId,
      contentId,
      contentStream: stream,
      ...(spec.kind === "garbled-encoding" ? { extraFont: "broken" } : {}),
      ...(extraImage ? { extraImage: true } : {}),
    });
  }

  let brokenFontId: number | undefined;
  if (pageBodyEntries.some((p) => p.extraFont === "broken")) {
    brokenFontId = nextObjId++;
  }
  let imageObjId: number | undefined;
  if (pageBodyEntries.some((p) => (p as { extraImage?: boolean }).extraImage)) {
    imageObjId = nextObjId++;
  }

  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjIds.length} >>\nendobj\n`,
  );
  objects.push(
    `3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
  );

  for (const entry of pageBodyEntries) {
    const fontEntries =
      entry.extraFont === "broken" && brokenFontId !== undefined
        ? `/F1 3 0 R /FBroken ${brokenFontId} 0 R`
        : `/F1 3 0 R`;
    const xobjDict =
      (entry as { extraImage?: boolean }).extraImage && imageObjId !== undefined
        ? ` /XObject << /Im1 ${imageObjId} 0 R >>`
        : "";
    objects.push(
      `${entry.pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << ${fontEntries} >>${xobjDict} >> /Contents ${entry.contentId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${entry.contentId} 0 obj\n<< /Length ${Buffer.byteLength(entry.contentStream, "latin1")} >>\nstream\n${entry.contentStream}\nendstream\nendobj\n`,
    );
  }

  if (brokenFontId !== undefined) {
    // 故意不提供 ToUnicode 且设为 Type0/Identity-H 制造字体编码缺口
    objects.push(
      `${brokenFontId} 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /BrokenCustomFont /Encoding /Identity-H >>\nendobj\n`,
    );
  }

  if (imageObjId !== undefined) {
    const rawRgb = "\x80\x80\x80";
    objects.push(
      `${imageObjId} 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rawRgb.length} >>\nstream\n${rawRgb}\nendstream\nendobj\n`,
    );
  }

  const header = "%PDF-1.4\n";
  const parts: string[] = [header];
  const offsets: number[] = [0];
  let cursor = Buffer.byteLength(header, "ascii");

  // 按 objId 升序写入保证 xref 索引准确
  const numbered = objects
    .map((body) => ({
      id: Number(body.slice(0, body.indexOf(" "))),
      body,
    }))
    .sort((a, b) => a.id - b.id);

  for (const item of numbered) {
    offsets[item.id] = cursor;
    parts.push(item.body);
    cursor += Buffer.byteLength(item.body, "latin1");
  }

  const xrefOffset = Buffer.byteLength(parts.join(""), "latin1");
  const maxId = numbered[numbered.length - 1]!.id;
  parts.push(`xref\n0 ${maxId + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= maxId; id += 1) {
    const off = offsets[id] ?? 0;
    parts.push(`${String(off).padStart(10, "0")} 00000 n \n`);
  }
  parts.push(
    `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
  return Buffer.from(parts.join(""), "latin1");
}

function resolveDocParserSpecPath(): string {
  const specRoot =
    process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
  const candidates = [
    path.join(
      specRoot,
      "openspec/changes/add-doc-parser-core/specs/ingestion/doc-parser/spec.md",
    ),
    path.join(specRoot, "openspec/specs/ingestion/doc-parser/spec.md"),
  ];
  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[1]!;
}

describe("TC-01 PDF smart classification, selective OCR & Spec-Code Parity", () => {
  it.skipIf(!hasPdfInspectorBins)("classifies text/scanned/mixed PDFs with real pdf-inspector and selectively routes OCR", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc01-"));
    tempDirs.push(tmpDir);

    // 验证二进制已编译就绪
    await fs.access(DETECT_PDF_BIN);
    await fs.access(PDF2MD_BIN);

    // 1. 构造可控本地 OCR worker fixture 脚本，记录接收到的页码
    const ocrTracePath = path.join(tmpDir, "ocr-pages.log");
    const mockOcrScript = path.join(tmpDir, "mock-ocr.mjs");
    await fs.writeFile(
      mockOcrScript,
      [
        'import fs from "node:fs";',
        'const payload = JSON.parse(fs.readFileSync(0, "utf8"));',
        `fs.appendFileSync(${JSON.stringify(ocrTracePath)}, JSON.stringify(payload.pages) + "\\n");`,
        'const pages = payload.pages.map((p) => ({',
        '  pageNumber: p,',
        '  text: `## OCR Page ${p}\\nPOST /v1/items Create item`,',
        '  confidence: 0.94',
        '}));',
        'process.stdout.write(JSON.stringify({ engine: "paddleocr-pp-ocrv6-test", pages }));',
      ].join("\n"),
      "utf8",
    );

    const ocrBackend = new PaddleOcrSubprocessBackend({
      command: process.execPath,
      baseArgs: [mockOcrScript],
      engineName: "paddleocr-pp-ocrv6-test",
    });

    // A. TextBased PDF: 不应触发 OCR
    const textPdfPath = path.join(tmpDir, "text-only.pdf");
    await fs.writeFile(
      textPdfPath,
      buildMinimalPdf([
        {
          kind: "text",
          lines: [
            "Users Service API",
            "GET /v1/users Fetch active users list",
            "This native text PDF has rich extractable prose across the page.",
          ],
        },
      ]),
    );

    const textRes = await runParsePipeline({
      inputPath: textPdfPath,
      workdir: tmpDir,
      emit: "ir",
      ocrMode: "auto",
      ocrBackend,
    });
    expect(textRes.document.sourceFormat).toBe("pdf");
    expect(textRes.document.classification).toBe("text");
    expect(textRes.document.classifyLatencyMs).toBeGreaterThanOrEqual(0);
    expect(textRes.document.pages).toHaveLength(1);
    expect(textRes.document.pages![0]!.ocrApplied).toBe(false);
    expect(textRes.document.extractedEndpoints?.some((e) => e.path === "/v1/users")).toBe(
      true,
    );

    // B. Scanned PDF: 路由第 1 页至本地 OCR 并保留来源与置信度
    const scanPdfPath = path.join(tmpDir, "scanned.pdf");
    await fs.writeFile(scanPdfPath, buildMinimalPdf([{ kind: "empty-scan" }]));

    const scanRes = await runParsePipeline({
      inputPath: scanPdfPath,
      workdir: tmpDir,
      emit: "openapi",
      ocrMode: "auto",
      ocrBackend,
    });
    expect(scanRes.document.classification).toBe("scanned");
    expect(scanRes.document.pages![0]!.ocrApplied).toBe(true);
    expect(scanRes.document.pages![0]!.ocrEngine).toBe("paddleocr-pp-ocrv6-test");
    expect(scanRes.document.pages![0]!.confidence).toBeCloseTo(0.94, 2);
    expect(scanRes.apiSpec?.paths["/v1/items"]?.post).toBeDefined();

    // C. Mixed PDF: 仅第 2 页无文字，第 1 页走直提，第 2 页走选择性 OCR
    const mixedPdfPath = path.join(tmpDir, "mixed.pdf");
    await fs.writeFile(
      mixedPdfPath,
      buildMinimalPdf([
        {
          kind: "text",
          lines: [
            "Overview Section",
            "GET /v1/health Check service health status cleanly with rich details",
            "Authentication requires a valid workspace token and structured envelope headers.",
            "All responses adhere strictly to canonical JSON schema version one point zero.",
          ],
        },
        { kind: "empty-scan" },
      ]),
    );

    const mixedRes = await runParsePipeline({
      inputPath: mixedPdfPath,
      workdir: tmpDir,
      emit: "ir",
      ocrMode: "auto",
      ocrBackend,
    });
    expect(mixedRes.document.pages).toHaveLength(2);
    expect(mixedRes.document.pages![0]!.ocrApplied).toBe(false);
    expect(mixedRes.document.pages![1]!.ocrApplied).toBe(true);
    expect(mixedRes.spans.map((s) => s.stage)).toEqual([
      "classify",
      "extract",
      "ocr",
      "structure",
      "emit",
    ]);

    // D. 损坏字体编码页（或使用 --ocr off 跳过 vs --ocr auto 回退）：
    const brokenPdfPath = path.join(tmpDir, "broken-encoding.pdf");
    await fs.writeFile(
      brokenPdfPath,
      buildMinimalPdf([{ kind: "garbled-encoding" }]),
    );
    const brokenAuto = await runParsePipeline({
      inputPath: brokenPdfPath,
      workdir: tmpDir,
      emit: "ir",
      ocrMode: "auto",
      ocrBackend,
    });
    expect(brokenAuto.document.pages![0]!.ocrApplied).toBe(true);

    const brokenOff = await runParsePipeline({
      inputPath: brokenPdfPath,
      workdir: tmpDir,
      emit: "ir",
      ocrMode: "off",
      ocrBackend,
    });
    expect(brokenOff.document.pages![0]!.ocrApplied).toBe(false);
  });

  it.skipIf(!hasPdfInspectorBins)("rejects missing OCR runtime cleanly with actionable PARSE_FAILED when --ocr force runs without paddleocr", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-noocr-"));
    tempDirs.push(tmpDir);
    const pdfPath = path.join(tmpDir, "sample.pdf");
    await fs.writeFile(pdfPath, buildMinimalPdf([{ kind: "empty-scan" }]));

    let stderr = "";
    let stdout = "";
    const code = await runCli(
      ["parse", "--workdir", tmpDir, "--input", pdfPath, "--ocr", "force", "--json"],
      {
        stdout: { write: (c) => ((stdout += String(c)), true) },
        stderr: { write: (c) => ((stderr += String(c)), true) },
      },
    );
    expect(code).toBe(3);
    expect(stdout).toBe("");
    const env = JSON.parse(stderr);
    expect(env.error.code).toBe("PARSE_FAILED");
    expect(env.error.hint).toContain("setup-paddleocr-venv.sh");
  });

  it.skipIf(!hasSpecRepo())("matches core 7 format families in ingestion/doc-parser spec (Spec-Code Parity)", async () => {
    const specRoot =
      process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
    const activeSpec = path.join(
      specRoot,
      "openspec/changes/add-doc-parser-core/specs/ingestion/doc-parser/spec.md",
    );
    const mainSpec = path.join(
      specRoot,
      "openspec/specs/ingestion/doc-parser/spec.md",
    );
    let specContent = "";
    try {
      specContent = await fs.readFile(mainSpec, "utf8");
    } catch {
      specContent = await fs.readFile(activeSpec, "utf8");
    }

    const expectedExts = [
      ".pdf",
      ".md",
      ".docx",
      ".doc",
      ".docm",
      ".xlsx",
      ".xls",
      ".xlsm",
      ".pptx",
      ".ppt",
      ".rtf",
      ".odt",
      ".ods",
      ".odp",
      ".epub",
      ".csv",
      ".yaml",
      ".yml",
      ".json",
    ];
    for (const ext of expectedExts) {
      expect(specContent).toContain(ext);
      expect(CORE_SUPPORTED_EXTENSIONS).toContain(ext);
      if (ext !== ".pdf") {
        expect(detectDocumentFormat(`sample${ext}`)).toBeTruthy();
      }
    }
    expect(createDefaultParserRegistry().listStrategies().length).toBeGreaterThanOrEqual(5);
    expect(resolveDocParserSpecPath()).toBeTruthy();
  });
});
