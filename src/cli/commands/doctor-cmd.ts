import fs from "node:fs";
import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import { resolvePackageRoot } from "../../core/package-root.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  getEnvCaseInsensitive,
  resolveExecutableName,
  resolvePythonBin,
  resolveToolCommand,
  resolveVenvPython,
  type PlatformKind,
} from "../../runtime/platform.js";
import { parseFlags } from "./arg-utils.js";

export type DoctorCheckStatus = "ok" | "warn" | "missing" | "fail";

export interface DoctorCheckItem {
  readonly name: string;
  readonly category: "runtime" | "worker" | "toolchain" | "env";
  readonly status: DoctorCheckStatus;
  readonly detail: string;
  readonly path?: string;
  readonly remediation?: string;
}

export interface DoctorReport {
  readonly platform: PlatformKind;
  readonly nodeVersion: string;
  readonly healthy: boolean;
  readonly summary: {
    readonly ok: number;
    readonly warn: number;
    readonly missing: number;
    readonly fail: number;
  };
  readonly checks: readonly DoctorCheckItem[];
}

const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 13;

function parseNodeVersion(raw: string): { major: number; minor: number } {
  const parts = raw.replace(/^v/, "").split(".");
  return {
    major: Number(parts[0] ?? 0) || 0,
    minor: Number(parts[1] ?? 0) || 0,
  };
}

export function runDoctorChecks(options: {
  readonly platform?: PlatformKind;
  readonly nodeVersion?: string;
  readonly packageRoot?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly existsSync?: (p: string) => boolean;
} = {}): DoctorReport {
  const platform = options.platform ?? process.platform;
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const pkgRoot = options.packageRoot ?? resolvePackageRoot();
  const env = options.env ?? process.env;
  const exists = options.existsSync ?? fs.existsSync;
  const pathImpl = platform === "win32" ? path.win32 : path.posix;

  const checks: DoctorCheckItem[] = [];

  // 1. Node.js runtime baseline (>= 22.13.0 for SQLite FTS5)
  const parsedNode = parseNodeVersion(nodeVersion);
  const nodeOk =
    parsedNode.major > MIN_NODE_MAJOR ||
    (parsedNode.major === MIN_NODE_MAJOR && parsedNode.minor >= MIN_NODE_MINOR);
  checks.push({
    name: "node",
    category: "runtime",
    status: nodeOk ? "ok" : "fail",
    detail: nodeOk
      ? `Node.js v${nodeVersion} (>= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0)`
      : `Node.js v${nodeVersion} is below recommended >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0 (required for built-in node:sqlite)`,
    remediation: nodeOk ? undefined : "Upgrade Node.js to >= 22.13.0 LTS",
  });

  // 2. Native workers under .tools/bin
  const nativeWorkers: ReadonlyArray<{ bin: string; task: string; label: string }> = [
    { bin: "go-ast-extractor", task: "build-code", label: "Go AST extractor binary" },
    { bin: "detect-pdf", task: "build-doc", label: "PDF detector binary" },
    { bin: "pdf2md", task: "build-doc", label: "PDF-to-Markdown binary" },
    { bin: "WeKnora-lite", task: "build-weknora", label: "WeKnora-lite RAG binary" },
  ];
  for (const w of nativeWorkers) {
    const fileName = resolveExecutableName(w.bin, platform);
    const candidate = pathImpl.join(pkgRoot, ".tools", "bin", fileName);
    const present = exists(candidate);
    checks.push({
      name: w.bin,
      category: "worker",
      status: present ? "ok" : "missing",
      detail: present ? `${w.label} ready` : `${w.label} not built (optional; fallback available)`,
      ...(present ? { path: candidate } : {}),
      ...(present ? {} : { remediation: `npm run workers:setup -- ${w.task}` }),
    });
  }

  // 3. Python worker virtualenvs
  const venvs: ReadonlyArray<{ name: string; dir: string; task: string }> = [
    { name: "venv-markitdown", dir: ".tools/venv-markitdown", task: "setup-markitdown" },
    { name: "paddleocr-venv", dir: ".tools/paddleocr-venv", task: "setup-paddleocr" },
  ];
  for (const v of venvs) {
    const pyPath = resolveVenvPython(pathImpl.join(pkgRoot, v.dir), platform);
    const present = exists(pyPath);
    checks.push({
      name: v.name,
      category: "worker",
      status: present ? "ok" : "missing",
      detail: present ? "Python virtualenv ready" : "Python virtualenv not initialized (optional)",
      ...(present ? { path: pyPath } : {}),
      ...(present ? {} : { remediation: `npm run workers:setup -- ${v.task}` }),
    });
  }

  // 4. Optional local toolchains & upstream CLIs
  const pyResolved = resolvePythonBin("SPEC2AGENT_PYTHON_BIN", { platform, env, existsSync: exists });
  const pyCmd = resolveToolCommand([pyResolved.command], { platform, env, existsSync: exists });
  checks.push({
    name: "python",
    category: "toolchain",
    status: pyCmd ? "ok" : "warn",
    detail: pyCmd ? "Python interpreter available" : "Python interpreter not detected on PATH",
    ...(pyCmd ? { path: pyCmd.command } : {}),
    ...(pyCmd ? {} : { remediation: "Install Python 3.12+ or set SPEC2AGENT_PYTHON_BIN" }),
  });

  const optionalTools: ReadonlyArray<{ name: string; candidates: readonly string[]; hint: string }> = [
    { name: "go", candidates: ["go"], hint: "Install Go 1.22+ for Go AST extraction & WeKnora-lite build" },
    { name: "redocly", candidates: ["redocly"], hint: "Install @redocly/cli or rely on builtin OpenAPI linter" },
    {
      name: "openapi-mcp-generator",
      candidates: ["openapi-mcp-generator"],
      hint: "Install openapi-mcp-generator for TypeScript MCP server codegen",
    },
  ];
  for (const tool of optionalTools) {
    const resolved = resolveToolCommand(tool.candidates, {
      platform,
      env,
      existsSync: exists,
      extraDirs: [pathImpl.join(pkgRoot, "node_modules", ".bin")],
    });
    checks.push({
      name: tool.name,
      category: "toolchain",
      status: resolved ? "ok" : "missing",
      detail: resolved ? `${tool.name} available` : `${tool.name} not installed (optional)`,
      ...(resolved ? { path: resolved.command } : {}),
      ...(resolved ? {} : { remediation: tool.hint }),
    });
  }

  // 5. Key environment variables (boolean presence ONLY — never expose values!)
  const envKeys = [
    "SPEC2AGENT_MCP_TOKEN",
    "SPEC2AGENT_DIFY_KB_TOKEN",
    "SPEC2AGENT_EMBEDDING_URL",
    "SPEC2AGENT_DEFAULT_BASE_URL",
  ] as const;
  for (const key of envKeys) {
    const val = getEnvCaseInsensitive(key, env, platform);
    const configured = typeof val === "string" && val.trim().length > 0;
    checks.push({
      name: key,
      category: "env",
      status: configured ? "ok" : "warn",
      detail: configured ? "configured" : "not set (optional)",
    });
  }

  const summary = {
    ok: checks.filter((c) => c.status === "ok").length,
    warn: checks.filter((c) => c.status === "warn").length,
    missing: checks.filter((c) => c.status === "missing").length,
    fail: checks.filter((c) => c.status === "fail").length,
  };

  return {
    platform,
    nodeVersion,
    healthy: summary.fail === 0,
    summary,
    checks,
  };
}

function renderDoctorText(report: DoctorReport): string {
  const lines = [
    `Spec2Agent Doctor (${report.platform}, Node v${report.nodeVersion}) — healthy=${String(report.healthy)}`,
    `Summary: ok=${report.summary.ok} | warn=${report.summary.warn} | missing=${report.summary.missing} | fail=${report.summary.fail}`,
    "",
  ];
  for (const c of report.checks) {
    const loc = c.path ? ` (${c.path})` : "";
    const fix = c.remediation ? ` -> ${c.remediation}` : "";
    lines.push(`  [${c.status.toUpperCase().padEnd(7)}] ${c.category.padEnd(9)} ${c.name.padEnd(26)} ${c.detail}${loc}${fix}`);
  }
  return lines.join("\n");
}

function renderDoctorNdjson(report: DoctorReport): readonly NdjsonRecord[] {
  return [
    ...report.checks.map((c) => ({ type: "item" as const, kind: c.category, payload: c })),
    {
      type: "summary" as const,
      platform: report.platform,
      nodeVersion: report.nodeVersion,
      healthy: report.healthy,
      summary: report.summary,
    },
  ];
}

export const doctorCommand: CommandDefinition<DoctorReport> = {
  name: "doctor",
  description: "Diagnose local Node runtime, native workers, Python venvs, optional CLIs, and env readiness offline",
  implemented: true,
  mutatingOrIo: false,
  wave: "Wave 3 (Issue #26)",
  handler: (ctx: CommandContext) => {
    const f = parseFlags(
      ctx.argv,
      {
        bool: ["--strict"],
        hint: "Usage: spec2agent doctor [--strict] [--json|--ndjson]",
      },
      "doctor",
    );
    const report = runDoctorChecks();
    if (f.bools.has("--strict") && !report.healthy) {
      throw new WireError(
        "DEPENDENCY_MISSING",
        `Environment baseline check failed (fail=${report.summary.fail})`,
        { hint: "Run `spec2agent doctor` to inspect failing checks and remediation steps" },
      );
    }
    return {
      data: report,
      textRenderer: renderDoctorText,
      ndjsonRenderer: renderDoctorNdjson,
    };
  },
};

export function registerDoctorCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(doctorCommand);
}
