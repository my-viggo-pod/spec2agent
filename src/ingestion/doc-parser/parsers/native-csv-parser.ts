import fs from "node:fs/promises";
import path from "node:path";
import { validateDocumentIR } from "../../../ir/document-ir.js";
import { computeContentHash } from "../../../ir/hash.js";
import {
  buildApiSpecFromDocument,
  extractEndpointCandidates,
  extractMarkdownSections,
} from "../markdown-structurer.js";
import type { ParseRequest, ParserStrategy, ParserStrategyOutput } from "../types.js";

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === "," && !inQuotes) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * 纯本地 CSV -> GFM 表格 Markdown 内置解析器（供 anydoc 缺失或作为 builtin 回退）
 */
export class NativeCsvBuiltinParserStrategy implements ParserStrategy {
  public readonly id = "builtin-csv";
  public readonly supportedFormats = ["csv"] as const;
  public readonly priority = 200;

  public canHandle(_inputPath: string, detectedFormat: string): boolean {
    return detectedFormat === "csv";
  }

  public async parse(req: ParseRequest): Promise<ParserStrategyOutput> {
    const tExtract = Date.now();
    const raw = await fs.readFile(req.inputPath, "utf8");
    const extractMs = Math.max(0, Date.now() - tExtract);

    const tStruct = Date.now();
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);

    let markdown: string;
    if (lines.length === 0) {
      markdown = `# ${path.basename(req.inputPath)}\n`;
    } else {
      const rows = lines.map(parseCsvLine);
      const header = rows[0]!;
      const separator = header.map(() => "---");
      const body = rows.slice(1);
      const formatRow = (cells: string[]) =>
        `| ${cells.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`;

      markdown = [
        `# ${path.basename(req.inputPath)}`,
        "",
        formatRow(header),
        formatRow(separator),
        ...body.map(formatRow),
        "",
      ].join("\n");
    }

    const sections = extractMarkdownSections(markdown, "csv");
    const endpoints = extractEndpointCandidates(markdown, req.inputPath);
    const contentHash = computeContentHash(raw);
    const docId = `doc-${contentHash.slice("sha256:".length, "sha256:".length + 12)}`;

    const document = validateDocumentIR({
      docId,
      sourceFormat: "csv",
      classification: "structured",
      sections,
      ...(endpoints.length > 0 ? { extractedEndpoints: endpoints } : {}),
      provenance: {
        artifactId: docId,
        sourcePath: req.inputPath,
        contentHash,
        producer: `spec2agent/${this.id}`,
        producedAt: new Date().toISOString(),
        pageOrLineRef: `L1-L${Math.max(1, lines.length)}`,
      },
    });
    const structureMs = Math.max(0, Date.now() - tStruct);

    return {
      document,
      markdown,
      apiSpec: buildApiSpecFromDocument(document),
      spans: [
        { stage: "classify", durationMs: 0, detail: { format: "csv" } },
        { stage: "extract", durationMs: extractMs, detail: { rows: lines.length } },
        { stage: "ocr", durationMs: 0, detail: { skipped: true } },
        { stage: "structure", durationMs: structureMs, detail: { sections: sections.length } },
      ],
    };
  }
}
