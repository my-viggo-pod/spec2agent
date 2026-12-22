import fs from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../../core/exit-codes.js";
import { resolvePythonBin } from "../../../runtime/platform.js";
import { SubprocessRunner } from "../../../runtime/subprocess-runner.js";
import type { ParserStrategy, ParserStrategyOutput, ParseRequest } from "../types.js";
import { resolveWorkerScript } from "./worker-path.js";
import { buildDocumentFromMarkdown, sha256OfFile } from "./shared.js";

export const MAX_ZIP_DEPTH = 3;

/**
 * ZIP 容器解析器：Python 标准库安全解压后，条目逐个回流同一解析管线
 */
export class ZipRecursiveParserStrategy implements ParserStrategy {
  public readonly id = "zip-recursive";
  public readonly supportedFormats = ["zip"] as const;
  public readonly priority = 10;

  public constructor(private readonly runner = new SubprocessRunner()) {}

  public canHandle(_p: string, f: string): boolean {
    return f === "zip";
  }

  public async parse(req: ParseRequest): Promise<ParserStrategyOutput> {
    const depth = req.depth ?? 0;
    if (depth >= MAX_ZIP_DEPTH) {
      throw new WireError("INVALID_INPUT", `ZIP nesting exceeds depth limit ${MAX_ZIP_DEPTH}`);
    }
    if (!req.nested) {
      throw new WireError("INTERNAL_ERROR", "ZIP parser requires nested parse callback");
    }
    const t0 = Date.now();
    const tmpRoot = path.join(req.workdir, ".spec2agent/tmp");
    await fs.mkdir(tmpRoot, { recursive: true });
    // 使用独立随机临时目录，并将 worker 执行完整纳入 try/finally 防止并发竞争与异常泄漏
    const destDir = await fs.mkdtemp(path.join(tmpRoot, `zip-d${depth}-`));

    try {
      const py = resolvePythonBin("SPEC2AGENT_PYTHON_BIN");
      const res = await this.runner.run({
        command: py.command,
        args: [...py.args, resolveWorkerScript("zip_worker.py")],
        workdir: req.workdir,
        stdin: JSON.stringify({ zipPath: req.inputPath, destDir }),
        timeoutMs: 30_000,
        envAllowlist: ["PATH", "LANG", "LC_ALL"],
      });
      if (res.exitCode === 5) {
        throw new WireError("PERMISSION_DENIED", `Unsafe ZIP entry: ${res.stderr.trim().slice(0, 200)}`);
      }
      if (res.exitCode !== 0) {
        throw new WireError("INVALID_INPUT", `ZIP extraction failed: ${res.stderr.trim().slice(0, 200)}`);
      }
      let entries: string[];
      try {
        const parsed = JSON.parse(res.stdout) as { entries?: unknown };
        if (!Array.isArray(parsed.entries) || !parsed.entries.every((e) => typeof e === "string")) {
          throw new Error("Missing 'entries' string array");
        }
        entries = parsed.entries;
      } catch (err) {
        throw new WireError(
          "PARSE_FAILED",
          `Invalid JSON from zip worker: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const parts: string[] = [`# ${path.basename(req.inputPath)}`, ""];
      const skipped: string[] = [];
      for (const rel of entries) {
        try {
          const out = await req.nested(path.join(destDir, rel));
          const displayRel = rel.replace(/\\/g, "/");
          parts.push(`## ${displayRel}`, "", out.markdown.trim(), "");
        } catch (err) {
          if (err instanceof WireError && err.code === "UNSUPPORTED_FORMAT") {
            skipped.push(rel);
            continue;
          }
          throw err;
        }
      }
      const markdown = `${parts.join("\n").trimEnd()}\n`;
      const document = buildDocumentFromMarkdown({
        inputPath: req.inputPath,
        format: "zip",
        markdown,
        producer: `spec2agent/${this.id}`,
        contentHash: await sha256OfFile(req.inputPath),
      });
      return {
        document,
        markdown,
        spans: [
          { stage: "classify", durationMs: 0, detail: { format: "zip", entries: entries.length, skipped } },
          { stage: "extract", durationMs: Date.now() - t0 },
          { stage: "ocr", durationMs: 0, detail: { skipped: true } },
          { stage: "structure", durationMs: 0, detail: { sections: document.sections.length } },
        ],
      };
    } finally {
      await fs.rm(destDir, { recursive: true, force: true });
    }
  }
}
