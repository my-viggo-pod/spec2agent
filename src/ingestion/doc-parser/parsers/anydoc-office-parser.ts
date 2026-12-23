import fs from "node:fs";
import path from "node:path";
import { WireError } from "../../../core/exit-codes.js";
import { resolvePackageRoot } from "../../../core/package-root.js";
import { validateDocumentIR, type DocumentFormat } from "../../../ir/document-ir.js";
import { computeContentHash } from "../../../ir/hash.js";
import { SubprocessRunner } from "../../../runtime/subprocess-runner.js";
import {
  buildApiSpecFromDocument,
  extractEndpointCandidates,
  extractMarkdownSections,
} from "../markdown-structurer.js";
import type { ParseRequest, ParserStrategy, ParserStrategyOutput } from "../types.js";

const OFFICE_FORMATS: readonly DocumentFormat[] = [
  "docx",
  "doc",
  "docm",
  "xlsx",
  "xls",
  "xlsm",
  "pptx",
  "ppt",
  "rtf",
  "odt",
  "ods",
  "odp",
  "epub",
  "csv",
];

const OFFICE_FORMAT_SET = new Set<string>(OFFICE_FORMATS);

function getAnydocWorkerCandidatePath(): string {
  return path.join(
    resolvePackageRoot(),
    "dist/ingestion/doc-parser/workers/anydoc-worker.js",
  );
}

function hasAnydocBackend(): boolean {
  const customCmd = process.env.SPEC2AGENT_ANYDOC_CMD?.trim();
  if (customCmd && customCmd.length > 0) {
    return true;
  }
  return fs.existsSync(getAnydocWorkerCandidatePath());
}

function resolveAnydocWorkerPath(): string {
  const candidate = getAnydocWorkerCandidatePath();
  if (fs.existsSync(candidate)) {
    return candidate;
  }
  throw new WireError(
    "PARSE_FAILED",
    "Compiled anydoc worker not found; run 'npm run build' first",
    {
      hint: "Run `npm run build` in the spec2agent workspace to emit dist/ingestion/doc-parser/workers/anydoc-worker.js",
    },
  );
}

/**
 * Office 14 格式子解析器：通过 SubprocessRunner 调用本地隔离 anydoc worker 转为 GFM Markdown
 */
export class AnydocOfficeParserStrategy implements ParserStrategy {
  public readonly id = "anydoc-office";
  public readonly supportedFormats = OFFICE_FORMATS;
  public readonly priority = 10;
  private readonly runner: SubprocessRunner;

  public constructor(runner = new SubprocessRunner()) {
    this.runner = runner;
  }

  public canHandle(_inputPath: string, detectedFormat: DocumentFormat): boolean {
    if (!OFFICE_FORMAT_SET.has(detectedFormat)) {
      return false;
    }
    // 未编译 anydoc worker 且未显式配置 SPEC2AGENT_ANYDOC_CMD 时，将 csv 交由内置 NativeCsvBuiltinParserStrategy 降级处理
    if (detectedFormat === "csv" && !hasAnydocBackend()) {
      return false;
    }
    return true;
  }

  public async parse(req: ParseRequest): Promise<ParserStrategyOutput> {
    const customCmd = process.env.SPEC2AGENT_ANYDOC_CMD?.trim();
    const command = customCmd && customCmd.length > 0 ? customCmd : process.execPath;
    const args =
      customCmd && customCmd.length > 0
        ? [req.inputPath, req.detectedFormat]
        : [resolveAnydocWorkerPath(), req.inputPath, req.detectedFormat];

    const tExtract = Date.now();
    const res = await this.runner.run({
      command,
      args,
      workdir: req.workdir,
      timeoutMs: 30_000,
    });
    const extractMs = Math.max(0, Date.now() - tExtract);

    if (res.exitCode !== 0) {
      throw new WireError(
        "PARSE_FAILED",
        `anydoc worker failed for '${path.basename(req.inputPath)}' (exit ${res.exitCode}): ${res.stderr.trim() || "unknown error"}`,
        {
          hint: "Ensure the Office file is not password-protected or corrupted",
        },
      );
    }

    let markdown = "";
    try {
      const parsed = JSON.parse(res.stdout) as { markdown?: unknown };
      if (typeof parsed.markdown !== "string") {
        throw new Error("Missing 'markdown' field");
      }
      markdown = parsed.markdown;
    } catch (err) {
      throw new WireError(
        "PARSE_FAILED",
        `Invalid JSON output from anydoc worker: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const tStruct = Date.now();
    const rawBytes = await fs.promises.readFile(req.inputPath);
    const contentHash = computeContentHash(rawBytes);
    const docId = `doc-${contentHash.slice("sha256:".length, "sha256:".length + 12)}`;
    const sections = extractMarkdownSections(markdown, req.detectedFormat);
    const endpoints = extractEndpointCandidates(markdown, req.inputPath);

    const document = validateDocumentIR({
      docId,
      sourceFormat: req.detectedFormat,
      classification: "structured",
      sections,
      ...(endpoints.length > 0 ? { extractedEndpoints: endpoints } : {}),
      provenance: {
        artifactId: docId,
        sourcePath: req.inputPath,
        contentHash,
        producer: `spec2agent/${this.id}`,
        producedAt: new Date().toISOString(),
        pageOrLineRef: `L1-L${Math.max(1, markdown.split(/\r?\n/).length)}`,
      },
    });
    const structureMs = Math.max(0, Date.now() - tStruct);

    return {
      document,
      markdown,
      apiSpec: buildApiSpecFromDocument(document),
      spans: [
        { stage: "classify", durationMs: 0, detail: { format: req.detectedFormat } },
        { stage: "extract", durationMs: extractMs, detail: { engine: this.id } },
        { stage: "ocr", durationMs: 0, detail: { skipped: true } },
        { stage: "structure", durationMs: structureMs, detail: { sections: sections.length } },
      ],
    };
  }
}
