import fs from "node:fs";
import path from "node:path";
import { WireError } from "../../core/exit-codes.js";
import { resolvePackageRoot } from "../../core/package-root.js";
import { formatCrossPlatformHint, resolveExecutableName, resolveToolBinary } from "../../runtime/platform.js";
import { SubprocessRunner } from "../../runtime/subprocess-runner.js";
import type { AstExtractionResult } from "./types.js";

function resolveGoWorkerTarget(): { command: string; args: string[] } {
  const envBin = process.env.SPEC2AGENT_GO_AST_BIN?.trim();
  if (envBin && fs.existsSync(envBin)) {
    return { command: envBin, args: [] };
  }
  const root = resolvePackageRoot();
  const compiled = path.join(root, ".tools", "bin", resolveExecutableName("go-ast-extractor"));
  if (fs.existsSync(compiled)) {
    return { command: compiled, args: [] };
  }
  const srcGo = path.join(root, "src", "ingestion", "code-intel", "workers", "go_ast_extractor.go");
  if (fs.existsSync(srcGo)) {
    const goBin = resolveToolBinary(["go"], { envOverrideKey: "SPEC2AGENT_GO_BIN" }) ?? resolveExecutableName("go");
    return { command: goBin, args: ["run", srcGo] };
  }
  throw new WireError("PARSE_FAILED", "Go AST worker binary/source not found", {
    hint: formatCrossPlatformHint("build-code-workers", "to compile go-ast-extractor"),
  });
}

/**
 * Go 原生 AST 提取器（隔离执行标准库 go/parser + go/ast，支持导出 struct/func 与 HTTP 路由线索）
 */
export async function extractGoAst(
  entryPath: string,
  workdir: string,
  runner = new SubprocessRunner(),
): Promise<AstExtractionResult> {
  if (!fs.existsSync(entryPath)) {
    throw new WireError("INVALID_INPUT", `Entry path does not exist: '${entryPath}'`);
  }

  const target = resolveGoWorkerTarget();
  const res = await runner.run({
    command: target.command,
    args: target.args,
    workdir,
    stdin: JSON.stringify({ entryPath }),
    timeoutMs: 30_000,
    envAllowlist: ["PATH", "LANG", "LC_ALL", "HOME", "GOPATH", "GOCACHE", "GOMODCACHE"],
  });

  if (res.exitCode !== 0) {
    throw new WireError(
      "PARSE_FAILED",
      `Go AST worker failed (exit ${res.exitCode}): ${res.stderr.trim().slice(0, 300) || "unknown error"}`,
      { hint: formatCrossPlatformHint("build-code-workers", "or ensure Go >= 1.21 is installed") },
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
      `Invalid JSON from Go AST worker: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!parsed.filesScanned || parsed.filesScanned.length === 0) {
    throw new WireError("INVALID_INPUT", `No Go files found under '${entryPath}'`);
  }
  return parsed;
}
