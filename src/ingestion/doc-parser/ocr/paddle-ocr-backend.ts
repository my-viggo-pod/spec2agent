import fs from "node:fs";
import path from "node:path";
import { WireError } from "../../../core/exit-codes.js";
import { resolvePackageRoot } from "../../../core/package-root.js";
import { formatCrossPlatformHint, resolvePythonBin as resolvePlatformPythonBin, resolveVenvPython } from "../../../runtime/platform.js";
import { SubprocessRunner } from "../../../runtime/subprocess-runner.js";
import type { OcrBackend, OcrPageRequest, OcrPageResult } from "../types.js";

function resolvePaddleWorkerScript(): string {
  const root = resolvePackageRoot();
  const srcPath = path.join(root, "src/ingestion/doc-parser/workers/paddleocr_worker.py");
  if (fs.existsSync(srcPath)) {
    return srcPath;
  }
  const distPath = path.join(root, "dist/ingestion/doc-parser/workers/paddleocr_worker.py");
  if (fs.existsSync(distPath)) {
    return distPath;
  }
  throw new WireError("PARSE_FAILED", "paddleocr_worker.py not found in workspace");
}

function resolveOcrPython(repoRoot: string): { command: string; args: readonly string[] } {
  const venvPy = resolveVenvPython(path.join(repoRoot, ".tools", "paddleocr-venv"));
  if (fs.existsSync(venvPy)) {
    return { command: venvPy, args: [] };
  }
  return resolvePlatformPythonBin("SPEC2AGENT_PYTHON_BIN");
}

export interface PaddleOcrBackendOptions {
  readonly command?: string;
  readonly baseArgs?: readonly string[];
  readonly engineName?: string;
  readonly runner?: SubprocessRunner;
  readonly timeoutMs?: number;
}

/**
 * 本地 PaddleOCR 子进程后端（通过 SubprocessRunner 隔离执行，严禁云端 OCR 外呼）
 */
export class PaddleOcrSubprocessBackend implements OcrBackend {
  public readonly engineName: string;
  private readonly commandOverride?: string;
  private readonly baseArgs?: readonly string[];
  private readonly runner: SubprocessRunner;
  private readonly timeoutMs: number;

  public constructor(options: PaddleOcrBackendOptions = {}) {
    this.engineName = options.engineName ?? "paddleocr-pp-ocrv6";
    this.commandOverride = options.command;
    this.baseArgs = options.baseArgs;
    this.runner = options.runner ?? new SubprocessRunner();
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  public async recognizePages(req: OcrPageRequest): Promise<readonly OcrPageResult[]> {
    if (req.pages.length === 0) {
      return [];
    }

    const envCmd = process.env.SPEC2AGENT_OCR_CMD?.trim();
    const repoRoot = resolvePackageRoot();
    let command: string;
    let args: string[];

    if (this.commandOverride) {
      command = this.commandOverride;
      args = [...(this.baseArgs ?? [])];
    } else if (envCmd && envCmd.length > 0) {
      command = envCmd;
      args = [];
    } else {
      const py = resolveOcrPython(repoRoot);
      command = py.command;
      args = [...py.args, resolvePaddleWorkerScript()];
    }

    const res = await this.runner.run({
      command,
      args,
      workdir: req.workdir,
      stdin: JSON.stringify({ pdfPath: req.pdfPath, pages: req.pages }),
      timeoutMs: this.timeoutMs,
      envAllowlist: ["PATH", "LANG", "LC_ALL", "HOME"],
    });

    if (res.exitCode !== 0) {
      throw new WireError(
        "PARSE_FAILED",
        `Local OCR worker failed (exit ${res.exitCode}): ${res.stderr.trim() || "missing PaddleOCR runtime"}`,
        {
          hint: formatCrossPlatformHint("setup-paddleocr-venv", "or set SPEC2AGENT_OCR_CMD, or pass --ocr off for text-only extraction"),
        },
      );
    }

    let parsed: { engine?: unknown; pages?: unknown };
    try {
      parsed = JSON.parse(res.stdout) as { engine?: unknown; pages?: unknown };
    } catch (err) {
      throw new WireError(
        "PARSE_FAILED",
        `Invalid JSON response from OCR worker: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!Array.isArray(parsed.pages)) {
      throw new WireError("PARSE_FAILED", "OCR worker response missing 'pages' array");
    }

    const resolvedEngine =
      typeof parsed.engine === "string" && parsed.engine.trim().length > 0
        ? parsed.engine
        : this.engineName;

    return parsed.pages.map((entry) => {
      const rec = entry as {
        pageNumber?: unknown;
        text?: unknown;
        confidence?: unknown;
        engine?: unknown;
      };
      const pageNumber = Number(rec.pageNumber);
      const confidence =
        typeof rec.confidence === "number" && Number.isFinite(rec.confidence)
          ? Math.max(0, Math.min(1, rec.confidence))
          : 0.85;
      return {
        pageNumber,
        text: typeof rec.text === "string" ? rec.text : "",
        confidence,
        engine:
          typeof rec.engine === "string" && rec.engine.trim().length > 0
            ? rec.engine
            : resolvedEngine,
      };
    });
  }
}
