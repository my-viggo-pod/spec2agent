import path from "node:path";
import type { OutputFormat } from "../core/envelope.js";
import { WireError, redactSecrets } from "../core/exit-codes.js";

export interface ParsedGlobalFlags {
  readonly format: OutputFormat;
  readonly dryRun: boolean;
  readonly workdir?: string;
  readonly restArgv: readonly string[];
}

const DEFAULT_PATH_BEARING_FLAGS = new Set<string>([
  "--output",
  "-o",
  "--out",
  "--out-dir",
  "--input",
  "-i",
  "--entry",
  "--file",
  "--dir",
  "--config",
  "--spec",
  "--schema",
  "--db",
  "--category",
  "--dataset",
  "--recall-dataset",
  "--plugin-dir",
]);

const SHORT_PATH_FLAGS: readonly string[] = ["-o", "-i"];

const SENSITIVE_VALUE_FLAGS = new Set<string>([
  "--api-key",
  "--token",
  "--auth-token",
  "--target-token",
  "--secret",
  "--password",
]);

function isSensitiveValueFlag(flagLower: string): boolean {
  if (SENSITIVE_VALUE_FLAGS.has(flagLower)) return true;
  return (
    flagLower.startsWith("--") &&
    (flagLower.endsWith("-token") ||
      flagLower.endsWith("-api-key") ||
      flagLower.endsWith("-secret") ||
      flagLower.endsWith("-password"))
  );
}

const VALID_FORMATS = new Set<OutputFormat>(["text", "json", "ndjson"]);

/**
 * 在解析失败兜底路径中尽量识别调用方声明的结构化格式，保证 stderr 输出符合预期格式
 */
export function inferFormatHint(argv: readonly string[]): OutputFormat {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--json") return "json";
    if (token === "--ndjson") return "ndjson";
    if (token === "--format") {
      const next = argv[i + 1];
      if (next === "json" || next === "ndjson") return next;
    }
    if (token.startsWith("--format=")) {
      const val = token.slice("--format=".length);
      if (val === "json" || val === "ndjson") return val;
    }
  }
  return "text";
}

/**
 * 从残余参数中提取携带路径值的选项（支持 --flag=val、--flag val 及 -oVAL 连写短参）
 */
export function extractPathFlagValues(
  restArgv: readonly string[],
  extraFlags: readonly string[] = [],
): string[] {
  const allowedFlags =
    extraFlags.length > 0
      ? new Set<string>([...DEFAULT_PATH_BEARING_FLAGS, ...extraFlags])
      : DEFAULT_PATH_BEARING_FLAGS;

  const values: string[] = [];
  for (let i = 0; i < restArgv.length; i += 1) {
    const token = restArgv[i]!;
    if (token === "--") break;

    const eqIdx = token.indexOf("=");
    if (eqIdx > 0) {
      const flag = token.slice(0, eqIdx);
      const val = token.slice(eqIdx + 1);
      if (
        allowedFlags.has(flag) ||
        (flag === "--source" && !/^https?:\/\//i.test(val)) ||
        (flag === "--target" && val !== "mock" && val !== "live")
      ) {
        values.push(val);
      }
      continue;
    }

    if (allowedFlags.has(token) || token === "--source" || token === "--target") {
      const next = restArgv[i + 1];
      if (next !== undefined) {
        const skipSourceUrl = token === "--source" && /^https?:\/\//i.test(next);
        const skipEvalTarget = token === "--target" && (next === "mock" || next === "live");
        if (!skipSourceUrl && !skipEvalTarget) {
          values.push(next);
        }
        i += 1;
      }
      continue;
    }

    for (const shortFlag of SHORT_PATH_FLAGS) {
      if (token.startsWith(shortFlag) && token.length > shortFlag.length) {
        values.push(token.slice(shortFlag.length));
        break;
      }
    }
  }
  return values;
}

/**
 * 对 retry_argv 与 --dry-run 计划中的敏感 CLI 参数进行脱敏
 */
export function redactArgv(argv: readonly string[]): string[] {
  const redacted: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    const eqIdx = token.indexOf("=");
    if (eqIdx > 0) {
      const flag = token.slice(0, eqIdx).toLowerCase();
      if (isSensitiveValueFlag(flag)) {
        redacted.push(`${token.slice(0, eqIdx)}=[REDACTED]`);
        continue;
      }
    }

    if (isSensitiveValueFlag(token.toLowerCase())) {
      redacted.push(token);
      if (i + 1 < argv.length) {
        redacted.push("[REDACTED]");
        i += 1;
      }
      continue;
    }

    redacted.push(redactSecrets(token));
  }
  return redacted;
}

/**
 * 解析全局 CLI 标志并严格检测格式冲突、--workdir 吞噬相邻标志及冲突重复 --workdir
 */
export function parseGlobalFlags(argv: readonly string[]): ParsedGlobalFlags {
  const formatCandidates: OutputFormat[] = [];
  const workdirCandidates: string[] = [];
  let dryRun = false;
  const restArgv: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;

    if (token === "--") {
      restArgv.push(...argv.slice(i + 1));
      break;
    }

    if (token === "--json") {
      formatCandidates.push("json");
      continue;
    }

    if (token === "--ndjson") {
      formatCandidates.push("ndjson");
      continue;
    }

    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }

    if (token === "--format" || token.startsWith("--format=")) {
      let value: string | undefined;
      if (token === "--format") {
        value = argv[i + 1];
        if (value === undefined || value.startsWith("-")) {
          throw new WireError(
            "INVALID_ARGUMENT",
            "Flag '--format' requires a value: text | json | ndjson",
            { hint: "Example: --format json" },
          );
        }
        i += 1;
      } else {
        value = token.slice("--format=".length);
      }

      if (!VALID_FORMATS.has(value as OutputFormat)) {
        throw new WireError(
          "INVALID_ARGUMENT",
          `Unsupported output format '${value}'. Expected text, json, or ndjson`,
          { hint: "Use --format text, --format json, or --format ndjson" },
        );
      }
      formatCandidates.push(value as OutputFormat);
      continue;
    }

    if (token === "--workdir" || token.startsWith("--workdir=")) {
      let value: string | undefined;
      if (token === "--workdir") {
        value = argv[i + 1];
        if (value === undefined || value.length === 0 || value.startsWith("-")) {
          throw new WireError(
            "INVALID_ARGUMENT",
            "Flag '--workdir' requires a non-flag directory path",
            { hint: "Example: --workdir /tmp/job1" },
          );
        }
        i += 1;
      } else {
        value = token.slice("--workdir=".length);
        if (value.length === 0) {
          throw new WireError("INVALID_ARGUMENT", "Flag '--workdir' requires a path", {
            hint: "Example: --workdir=/tmp/job1",
          });
        }
      }
      workdirCandidates.push(path.resolve(value));
      continue;
    }

    restArgv.push(token);
  }

  const distinctFormats = new Set(formatCandidates);
  if (distinctFormats.size > 1) {
    throw new WireError(
      "INVALID_ARGUMENT",
      `Conflicting output format flags: ${[...distinctFormats].join(", ")}`,
      { hint: "Specify only one of --json, --ndjson, or --format <mode>" },
    );
  }

  const distinctWorkdirs = new Set(workdirCandidates);
  if (distinctWorkdirs.size > 1) {
    throw new WireError(
      "INVALID_ARGUMENT",
      `Conflicting '--workdir' flags specified: ${[...distinctWorkdirs].join(", ")}`,
      { hint: "Pass --workdir once with a single consistent directory" },
    );
  }

  const workdir = workdirCandidates[0];
  return {
    format: formatCandidates[0] ?? "text",
    dryRun,
    ...(workdir !== undefined ? { workdir } : {}),
    restArgv,
  };
}
