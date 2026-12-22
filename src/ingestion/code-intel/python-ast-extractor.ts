import fs from "node:fs";
import path from "node:path";
import { WireError } from "../../core/exit-codes.js";
import { resolvePackageRoot } from "../../core/package-root.js";
import { resolvePythonBin } from "../../runtime/platform.js";
import { SubprocessRunner } from "../../runtime/subprocess-runner.js";
import type { AstExtractionResult } from "./types.js";

function resolvePythonAstWorker(): string {
  const root = resolvePackageRoot();
  for (const base of ["src", "dist"]) {
    const candidate = path.join(root, base, "ingestion/code-intel/workers/python_ast_worker.py");
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new WireError("PARSE_FAILED", "python_ast_worker.py not found in workspace");
}

/**
 * Python 原生 AST 提取器（隔离执行标准库 ast.parse，支持 .pyi 覆盖与 FastAPI/Flask 路由线索）
 */
export async function extractPythonAst(
  entryPath: string,
  workdir: string,
  runner = new SubprocessRunner(),
): Promise<AstExtractionResult> {
  if (!fs.existsSync(entryPath)) {
    throw new WireError("INVALID_INPUT", `Entry path does not exist: '${entryPath}'`);
  }

  const py = resolvePythonBin("SPEC2AGENT_PYTHON_BIN");
  const res = await runner.run({
    command: py.command,
    args: [...py.args, resolvePythonAstWorker()],
    workdir,
    stdin: JSON.stringify({ entryPath }),
    timeoutMs: 30_000,
    envAllowlist: ["PATH", "LANG", "LC_ALL", "HOME"],
  });

  if (res.exitCode !== 0) {
    throw new WireError(
      "PARSE_FAILED",
      `Python AST worker failed (exit ${res.exitCode}): ${res.stderr.trim().slice(0, 300) || "unknown error"}`,
    );
  }

  let parsed: AstExtractionResult;
  try {
    const raw = JSON.parse(res.stdout) as Partial<AstExtractionResult>;
    if (
      !raw ||
      typeof raw !== "object" ||
      !Array.isArray(raw.filesScanned) ||
      !Array.isArray(raw.symbols) ||
      !Array.isArray(raw.staticRoutes)
    ) {
      throw new Error("Missing required AST result arrays");
    }
    parsed = {
      ...(raw as AstExtractionResult),
      symbols: raw.symbols.map((s) => ({
        ...s,
        parameters: Array.isArray(s.parameters) ? s.parameters : [],
      })),
    };
  } catch (err) {
    throw new WireError(
      "PARSE_FAILED",
      `Invalid JSON from Python AST worker: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!parsed.filesScanned || parsed.filesScanned.length === 0) {
    throw new WireError("INVALID_INPUT", `No Python files found under '${entryPath}'`);
  }
  return parsed;
}
