import fsSync from "node:fs";
import path from "node:path";
import { WireError } from "../core/exit-codes.js";
import { resolvePackageRoot } from "../core/package-root.js";
import { assertWithinWorkdir } from "../core/workdir-guard.js";
import type { ApiSpecIR } from "../ir/api-spec-ir.js";
import { SubprocessRunner } from "../runtime/subprocess-runner.js";
import { loadApiSpecFile } from "./schema-resolver.js";
import { DEFAULT_PREVIEW_SERVE_PORT } from "./types.js";

export type LintEngineKind = "auto" | "redocly" | "builtin";
export type MockEngineKind = "builtin" | "prism";
export type EvalEngineKind = "pytest" | "schemathesis";

export interface LintResult {
  readonly engine: "redocly" | "builtin";
  readonly degraded?: "builtin-lint";
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly endpointCount: number;
}

export interface PrismMockRunResult {
  readonly engine: "prism";
  readonly command: string;
  readonly args: readonly string[];
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface SchemathesisEvalResult {
  readonly engine: "schemathesis";
  readonly baseUrl: string;
  readonly passed: boolean;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}

const HTTP_METHODS = [
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
  "trace",
] as const;

function assertSafeCliArg(rawValue: string, label: string): string {
  const value = rawValue.trim();
  if (!value || value.includes("\0") || /[\r\n]/.test(value)) {
    throw new WireError("INVALID_ARGUMENT", `${label} must be a non-empty single-line value without null bytes`);
  }
  if (value.startsWith("-")) {
    throw new WireError("INVALID_ARGUMENT", `${label} must not start with '-' (got '${value}')`);
  }
  return value;
}

function assertSafeHttpBaseUrl(rawUrl: string, label: string): string {
  const value = assertSafeCliArg(rawUrl, label);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new WireError("INVALID_ARGUMENT", `${label} must be a valid http/https URL (got '${value}')`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WireError("INVALID_ARGUMENT", `${label} only supports http/https scheme (got '${parsed.protocol}')`);
  }
  return value;
}

export function findUpstreamBinary(
  candidates: readonly string[],
  envOverrideKey: string,
  workdir: string,
): string | undefined {
  const override = process.env[envOverrideKey]?.trim();
  if (override) {
    return fsSync.existsSync(override) ? override : undefined;
  }

  const extList = process.platform === "win32" ? [".cmd", ".exe", ""] : [""];
  const searchDirs = [
    path.join(workdir, "node_modules", ".bin"),
    path.join(resolvePackageRoot(), "node_modules", ".bin"),
    ...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean),
  ];

  for (const dir of searchDirs) {
    for (const name of candidates) {
      for (const ext of extList) {
        const full = path.join(dir, `${name}${ext}`);
        try {
          fsSync.accessSync(full, fsSync.constants.X_OK);
          return full;
        } catch {
          // continue searching
        }
      }
    }
  }
  return undefined;
}

/**
 * 零外部依赖离线 OpenAPI 结构校验（作为 @redocly/cli 缺失时的确定性回退）
 */
export function runBuiltinOpenApiLint(spec: ApiSpecIR): LintResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const seenOpIds = new Set<string>();
  let endpointCount = 0;

  if (!spec.info.title.trim()) {
    errors.push("info.title must not be empty");
  }
  if (!spec.info.version.trim()) {
    errors.push("info.version must not be empty");
  }

  const pathKeys = Object.keys(spec.paths);
  if (pathKeys.length === 0) {
    warnings.push("paths object is empty");
  }

  for (const [urlPath, item] of Object.entries(spec.paths)) {
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!op) continue;
      endpointCount += 1;
      if (!op.operationId) {
        warnings.push(`${method.toUpperCase()} ${urlPath}: missing operationId`);
      } else if (seenOpIds.has(op.operationId)) {
        errors.push(`Duplicate operationId '${op.operationId}' at ${method.toUpperCase()} ${urlPath}`);
      } else {
        seenOpIds.add(op.operationId);
      }
      if (!op.responses || Object.keys(op.responses).length === 0) {
        warnings.push(`${method.toUpperCase()} ${urlPath}: missing responses definition`);
      }
    }
  }

  return {
    engine: "builtin",
    valid: errors.length === 0,
    errors,
    warnings,
    endpointCount,
  };
}

/**
 * 委托 @redocly/cli 执行 OpenAPI 规范检查；auto 模式下未安装时确定性降级至 builtin-lint
 */
export async function runRedoclyLint(options: {
  readonly inputPath: string;
  readonly workdir: string;
  readonly engine: LintEngineKind;
  readonly strict?: boolean;
  readonly timeoutMs?: number;
}): Promise<LintResult> {
  const safeInput = assertWithinWorkdir(options.workdir, options.inputPath);
  const spec = await loadApiSpecFile(safeInput);

  if (options.engine === "builtin") {
    return runBuiltinOpenApiLint(spec);
  }

  const redoclyBin = findUpstreamBinary(["redocly"], "APIFORGE_REDOCLY_BIN", options.workdir);
  if (!redoclyBin) {
    if (options.engine === "redocly" || options.strict) {
      throw new WireError(
        "DEPENDENCY_MISSING",
        "Upstream '@redocly/cli' binary ('redocly') was not found",
        {
          hint: "Install with `npm i -g @redocly/cli` or pass `--engine builtin` for offline structural lint",
        },
      );
    }
    return {
      ...runBuiltinOpenApiLint(spec),
      degraded: "builtin-lint",
    };
  }

  const runner = new SubprocessRunner();
  const res = await runner.run({
    command: redoclyBin,
    args: ["lint", safeInput, "--format=json"],
    workdir: options.workdir,
    timeoutMs: options.timeoutMs ?? 60_000,
  });

  const errors: string[] = [];
  const warnings: string[] = [];
  try {
    const parsed = JSON.parse(res.stdout) as {
      problems?: Array<{ severity?: string; message?: string; ruleId?: string }>;
    };
    for (const prob of parsed.problems ?? []) {
      const msg = `${prob.ruleId ?? "redocly"}: ${prob.message ?? "lint issue"}`;
      if (prob.severity === "error") errors.push(msg);
      else warnings.push(msg);
    }
  } catch {
    if (res.exitCode !== 0) {
      errors.push(res.stderr.trim() || res.stdout.trim() || `redocly exited with code ${res.exitCode}`);
    }
  }

  const builtinCounts = runBuiltinOpenApiLint(spec);
  return {
    engine: "redocly",
    valid: res.exitCode === 0 && errors.length === 0,
    errors,
    warnings,
    endpointCount: builtinCounts.endpointCount,
  };
}

/**
 * 委托 @stoplight/prism-cli 启动/运行 OpenAPI Mock 服务（免 Fork，参数数组安全调用）
 */
export async function runPrismMock(options: {
  readonly inputPath: string;
  readonly workdir: string;
  readonly host?: string;
  readonly port?: number;
  readonly timeoutMs?: number;
}): Promise<PrismMockRunResult> {
  const safeInput = assertWithinWorkdir(options.workdir, options.inputPath);
  const host = assertSafeCliArg(options.host ?? "127.0.0.1", "host");
  const prismBin = findUpstreamBinary(["prism"], "APIFORGE_PRISM_BIN", options.workdir);
  if (!prismBin) {
    throw new WireError(
      "DEPENDENCY_MISSING",
      "Upstream '@stoplight/prism-cli' binary ('prism') was not found",
      {
        hint: "Install with `npm i -g @stoplight/prism-cli` or use `--engine builtin`",
      },
    );
  }
  const port = options.port ?? DEFAULT_PREVIEW_SERVE_PORT;
  const args = ["mock", "-h", host, "-p", String(port), safeInput];
  const runner = new SubprocessRunner();
  const res = await runner.run({
    command: prismBin,
    args,
    workdir: options.workdir,
    timeoutMs: options.timeoutMs ?? 60_000,
  });
  return {
    engine: "prism",
    command: prismBin,
    args,
    exitCode: res.exitCode,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

/**
 * 委托 Schemathesis 执行基于 OpenAPI Schema 的属性/模糊契约测试（免 Fork）
 */
export async function runSchemathesisEval(options: {
  readonly inputPath: string;
  readonly baseUrl: string;
  readonly workdir: string;
  readonly timeoutMs?: number;
}): Promise<SchemathesisEvalResult> {
  const safeInput = assertWithinWorkdir(options.workdir, options.inputPath);
  const safeBaseUrl = assertSafeHttpBaseUrl(options.baseUrl, "baseUrl");
  const stBin = findUpstreamBinary(
    ["schemathesis", "st"],
    "APIFORGE_SCHEMATHESIS_BIN",
    options.workdir,
  );
  if (!stBin) {
    throw new WireError(
      "DEPENDENCY_MISSING",
      "Upstream 'schemathesis' binary was not found",
      {
        hint: "Install with `pip install schemathesis` or use `--engine pytest`",
      },
    );
  }
  const runner = new SubprocessRunner();
  const res = await runner.run({
    command: stBin,
    args: ["run", safeInput, "--url", safeBaseUrl],
    workdir: options.workdir,
    timeoutMs: options.timeoutMs ?? 120_000,
  });
  return {
    engine: "schemathesis",
    baseUrl: safeBaseUrl,
    passed: res.exitCode === 0,
    exitCode: res.exitCode,
    durationMs: res.durationMs,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}
