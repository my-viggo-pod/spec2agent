import fs from "node:fs";
import path from "node:path";
import { WireError } from "../../../core/exit-codes.js";
import { resolvePackageRoot } from "../../../core/package-root.js";
import { formatCrossPlatformHint, resolvePythonBin, resolveVenvPython } from "../../../runtime/platform.js";
import { SubprocessRunner } from "../../../runtime/subprocess-runner.js";
import type { DocumentFormat } from "../../../ir/document-ir.js";
import type { ParserStrategy, ParserStrategyOutput, ParseRequest } from "../types.js";
import { resolveWorkerScript } from "./worker-path.js";
import { buildDocumentFromMarkdown, sha256OfFile } from "./shared.js";
import { createHash } from "node:crypto";

export function resolveMarkitdownPython(): string {
  const fromEnv = process.env.SPEC2AGENT_MARKITDOWN_PYTHON?.trim();
  if (fromEnv) return fromEnv;
  const venv = resolveVenvPython(path.join(resolvePackageRoot(), ".tools", "venv-markitdown"));
  return fs.existsSync(venv) ? venv : resolvePythonBin("SPEC2AGENT_MARKITDOWN_PYTHON").command;
}

export const MARKITDOWN_FORMATS = ["html", "msg", "ipynb", "youtube", "webpage"] as const;

/**
 * MarkItDown 隔离 Python 子进程解析器（HTML / Outlook .msg / .ipynb / YouTube URL）
 * 严禁云 OCR / 文档智能 / LLM 参数；仅经 SubprocessRunner 执行
 */
export class MarkItDownParserStrategy implements ParserStrategy {
  public readonly id = "markitdown";
  public readonly supportedFormats = MARKITDOWN_FORMATS;
  public readonly priority = 50;

  public constructor(private readonly runner = new SubprocessRunner()) {}

  public canHandle(_inputPath: string, detectedFormat: string): boolean {
    return (MARKITDOWN_FORMATS as readonly string[]).includes(detectedFormat);
  }

  public async parse(req: ParseRequest): Promise<ParserStrategyOutput> {
    const t0 = Date.now();
    const target = req.sourceUrl ?? req.inputPath;
    const res = await this.runner.run({
      command: resolveMarkitdownPython(),
      args: [resolveWorkerScript("markitdown_worker.py")],
      workdir: req.workdir,
      stdin: JSON.stringify({ input: target }),
      timeoutMs: 60_000,
      // 不透传任何 API Key，仅放行运行必需环境变量
      envAllowlist: ["PATH", "LANG", "LC_ALL", "HOME", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"],
    });
    if (res.exitCode !== 0) {
      throw new WireError(
        "PARSE_FAILED",
        `MarkItDown worker failed (exit ${res.exitCode}): ${res.stderr.trim().slice(0, 300) || "unknown error"}`,
        { hint: formatCrossPlatformHint("setup-markitdown-venv", "or set SPEC2AGENT_MARKITDOWN_PYTHON") },
      );
    }
    let parsed: { markdown?: unknown };
    try {
      parsed = JSON.parse(res.stdout) as { markdown?: unknown };
    } catch {
      throw new WireError("PARSE_FAILED", "Invalid JSON from MarkItDown worker");
    }
    const markdown = typeof parsed.markdown === "string" ? parsed.markdown : "";
    const extractMs = Date.now() - t0;
    const contentHash = req.sourceUrl
      ? `sha256:${createHash("sha256").update(req.sourceUrl).digest("hex")}`
      : await sha256OfFile(req.inputPath);
    const format = req.detectedFormat as DocumentFormat;
    const document = buildDocumentFromMarkdown({
      inputPath: req.inputPath || req.sourceUrl || "",
      format,
      markdown,
      producer: `spec2agent/${this.id}`,
      contentHash,
      ...(req.sourceUrl ? { sourceUri: req.sourceUrl } : {}),
    });
    return {
      document,
      markdown,
      spans: [
        { stage: "classify", durationMs: 0, detail: { format } },
        { stage: "extract", durationMs: extractMs, detail: { engine: "markitdown" } },
        { stage: "ocr", durationMs: 0, detail: { skipped: true } },
        { stage: "structure", durationMs: 0, detail: { sections: document.sections.length } },
      ],
    };
  }
}
