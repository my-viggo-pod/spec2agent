import fs from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../../core/exit-codes.js";
import { validateDocumentIR, type DocumentFormat } from "../../../ir/document-ir.js";
import { computeContentHash } from "../../../ir/hash.js";
import {
  buildApiSpecFromDocument,
  extractEndpointCandidates,
  extractMarkdownSections,
} from "../markdown-structurer.js";
import type { ParseRequest, ParserStrategy, ParserStrategyOutput } from "../types.js";

const STRUCTURED_LOG_EXTS = new Set([".ini", ".conf", ".log", ".spec2agent-doc"]);
const MAX_STRUCTURED_LOG_BYTES = 10 * 1024 * 1024;

/**
 * O05 C1 非默认 ParserStrategy 扩展实现：
 * 解析结构化 INI / CONF / API 端点日志文档为规范 DocumentIR 与 ApiSpecIR（纯本地零网络依赖）
 */
export class StructuredConfigLogParserStrategy implements ParserStrategy {
  public readonly id = "structured-config-log";
  public readonly supportedFormats: readonly DocumentFormat[] = ["text"];
  public readonly priority = 20;

  public canHandle(inputPath: string, detectedFormat: DocumentFormat): boolean {
    if (detectedFormat !== "text") return false;
    const ext = path.extname(inputPath).toLowerCase();
    return ext === "" || STRUCTURED_LOG_EXTS.has(ext);
  }

  public async parse(req: ParseRequest): Promise<ParserStrategyOutput> {
    const t0 = Date.now();
    const st = await fs.stat(req.inputPath);
    if (!st.isFile()) {
      throw new WireError("INVALID_INPUT", `Input '${req.inputPath}' is not a regular file`);
    }
    if (st.size > MAX_STRUCTURED_LOG_BYTES) {
      throw new WireError(
        "INVALID_INPUT",
        `Structured config/log input exceeds maximum allowed size (${MAX_STRUCTURED_LOG_BYTES} bytes)`,
      );
    }
    const raw = await fs.readFile(req.inputPath, "utf8");
    const lines = raw.split(/\r?\n/);

    // 将 [section] 与 key=value / 端点行归一化为 Markdown 节结构
    const mdLines: string[] = [`# ${path.basename(req.inputPath)}`, ""];
    let hasSection = false;
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (trimmed.length === 0 || trimmed.startsWith("#") || trimmed.startsWith(";")) {
        continue;
      }
      const secMatch = /^\[([^\]]+)\]$/.exec(trimmed);
      if (secMatch?.[1]) {
        const secTitle = secMatch[1].trim();
        if (secTitle.length === 0) continue;
        hasSection = true;
        mdLines.push(`## ${secTitle}`, "");
        continue;
      }
      if (!hasSection) {
        hasSection = true;
        mdLines.push("## General", "");
      }
      const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(trimmed);
      if (kv) {
        mdLines.push(`- **${kv[1]}**: ${kv[2]}`);
      } else {
        mdLines.push(trimmed);
      }
    }

    const markdown = `${mdLines.join("\n").trimEnd()}\n`;
    const extractMs = Math.max(0, Date.now() - t0);

    const tStruct = Date.now();
    const contentHash = computeContentHash(Buffer.from(raw, "utf8"));
    const docId = `doc-${contentHash.slice("sha256:".length, "sha256:".length + 12)}`;
    const sections = extractMarkdownSections(markdown, "ini");
    const endpoints = extractEndpointCandidates(markdown, req.inputPath);

    const document = validateDocumentIR({
      docId,
      sourceFormat: "text",
      classification: "structured",
      sections:
        sections.length > 0
          ? sections
          : [{ id: "ini-1", title: path.basename(req.inputPath), level: 1, content: markdown.trim() }],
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
        { stage: "classify", durationMs: 0, detail: { format: "text", extension: path.extname(req.inputPath) } },
        { stage: "extract", durationMs: extractMs, detail: { engine: this.id } },
        { stage: "ocr", durationMs: 0, detail: { skipped: true } },
        { stage: "structure", durationMs: structureMs, detail: { sections: document.sections.length } },
      ],
    };
  }
}
