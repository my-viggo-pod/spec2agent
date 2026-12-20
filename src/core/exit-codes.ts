// 规范化退出码注册表（0..9）、WireError 基类与敏感凭证脱敏工具
export type ExitRisk = "none" | "low" | "medium" | "high";

export type RetryableState = boolean | null;

export type ErrorCode =
  | "OK"
  | "INTERNAL_ERROR"
  | "INVALID_ARGUMENT"
  | "INVALID_INPUT"
  | "UNSUPPORTED_FORMAT"
  | "PARSE_FAILED"
  | "KB_UNAVAILABLE"
  | "LLM_UNAVAILABLE"
  | "DEPENDENCY_MISSING"
  | "GATE_BLOCKED"
  | "WORKER_TIMEOUT"
  | "AUTH_REQUIRED"
  | "PERMISSION_DENIED"
  | "NOT_IMPLEMENTED";

export interface ExitCodeEntry {
  readonly exitCode: number;
  readonly code: ErrorCode;
  readonly aliases: readonly ErrorCode[];
  readonly retryable: RetryableState;
  readonly risk: ExitRisk;
  readonly description: string;
}

export interface ErrorEnvelope {
  readonly ok: false;
  readonly error: {
    readonly code: ErrorCode;
    readonly message: string;
    readonly exit_code: number;
    readonly hint?: string;
    readonly retryable: RetryableState;
    readonly retry_argv: readonly string[];
    readonly risk?: ExitRisk;
  };
}

export interface WireErrorOptions {
  readonly hint?: string;
  readonly retryArgv?: readonly string[];
  readonly retryable?: RetryableState;
  readonly risk?: ExitRisk;
  readonly cause?: unknown;
}

// 严格对应 foundation/cli-wire-contract 规范的 0..9 退出码真值表
const CANONICAL_EXIT_CODES: readonly ExitCodeEntry[] = [
  {
    exitCode: 0,
    code: "OK",
    aliases: [],
    retryable: null,
    risk: "none",
    description: "Command completed successfully.",
  },
  {
    exitCode: 1,
    code: "INTERNAL_ERROR",
    aliases: [],
    retryable: null,
    risk: "high",
    description: "Unexpected internal error inside the control plane or worker.",
  },
  {
    exitCode: 2,
    code: "INVALID_ARGUMENT",
    aliases: ["INVALID_INPUT"],
    retryable: false,
    risk: "low",
    description: "Invalid CLI flag, malformed input schema, or conflicting options.",
  },
  {
    exitCode: 3,
    code: "UNSUPPORTED_FORMAT",
    aliases: ["PARSE_FAILED"],
    retryable: false,
    risk: "low",
    description: "Input file format is unsupported or failed to parse.",
  },
  {
    exitCode: 4,
    code: "KB_UNAVAILABLE",
    aliases: [],
    retryable: true,
    risk: "medium",
    description: "Knowledge base or local RAG engine is unavailable.",
  },
  {
    exitCode: 5,
    code: "LLM_UNAVAILABLE",
    aliases: ["DEPENDENCY_MISSING"],
    retryable: true,
    risk: "medium",
    description: "No LLM provider is configured or all registered providers failed.",
  },
  {
    exitCode: 6,
    code: "GATE_BLOCKED",
    aliases: [],
    retryable: false,
    risk: "medium",
    description: "Execution was blocked by a quality, coverage, or readiness gate.",
  },
  {
    exitCode: 7,
    code: "WORKER_TIMEOUT",
    aliases: [],
    retryable: true,
    risk: "medium",
    description: "External worker subprocess exceeded its configured timeout.",
  },
  {
    exitCode: 8,
    code: "AUTH_REQUIRED",
    aliases: ["PERMISSION_DENIED"],
    retryable: false,
    risk: "high",
    description: "Authentication is required or target path violates workdir boundary.",
  },
  {
    exitCode: 9,
    code: "NOT_IMPLEMENTED",
    aliases: [],
    retryable: false,
    risk: "low",
    description: "Subcommand is reserved for a later implementation wave.",
  },
] as const;

const BY_EXIT_CODE = new Map<number, ExitCodeEntry>();
const BY_CODE = new Map<ErrorCode, ExitCodeEntry>();

for (const entry of CANONICAL_EXIT_CODES) {
  if (BY_EXIT_CODE.has(entry.exitCode)) {
    throw new Error(`Duplicate exit code registration: ${entry.exitCode}`);
  }
  BY_EXIT_CODE.set(entry.exitCode, entry);

  if (BY_CODE.has(entry.code)) {
    throw new Error(`Duplicate error code registration: ${entry.code}`);
  }
  BY_CODE.set(entry.code, entry);

  for (const alias of entry.aliases) {
    if (BY_CODE.has(alias)) {
      throw new Error(`Duplicate error code alias registration: ${alias}`);
    }
    BY_CODE.set(alias, entry);
  }
}

/**
 * 脱敏常见凭证形态（Bearer Token、sk-* 密钥、URL userinfo 及显式传入的已知密钥）
 */
export function redactSecrets(
  text: string,
  knownSecrets: readonly string[] = [],
): string {
  let sanitized = text;
  const nonEmptySecrets = knownSecrets
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .sort((a, b) => b.length - a.length);

  for (const secret of nonEmptySecrets) {
    sanitized = sanitized.split(secret).join("[REDACTED]");
  }

  sanitized = sanitized.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  sanitized = sanitized.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]");
  sanitized = sanitized.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@]+@)/g, "$1[REDACTED]@");
  sanitized = sanitized.replace(
    /(["']?(?:api[_-]?key|secret|password|passwd|access[_-]?token|refresh[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["']?)([^\s"',;}\]]+)/gi,
    "$1[REDACTED]",
  );
  sanitized = sanitized.replace(
    /(authorization\s*:\s*)(?!Bearer\s+\[REDACTED\])([^\r\n,;]+)/gi,
    "$1[REDACTED]",
  );
  return sanitized;
}

/**
 * 类型化退出码只读注册表
 */
export const ExitCodeRegistry = {
  /** 返回按退出码升序排列的全部规范条目 */
  list(): readonly ExitCodeEntry[] {
    return CANONICAL_EXIT_CODES;
  },

  /** 根据整数退出码查询规范条目 */
  getByExitCode(exitCode: number): ExitCodeEntry | undefined {
    return BY_EXIT_CODE.get(exitCode);
  },

  /** 根据主错误码或别名查询规范条目 */
  getByCode(code: ErrorCode): ExitCodeEntry {
    const entry = BY_CODE.get(code);
    if (!entry) {
      throw new Error(`Unknown ErrorCode: ${code}`);
    }
    return entry;
  },

  /** 解析错误码对应的数字退出码 */
  resolveExitCode(code: ErrorCode): number {
    return ExitCodeRegistry.getByCode(code).exitCode;
  },
} as const;

/**
 * 统一 Wire 契约异常：用于向 CommandDispatcher 传递类型化错误语义
 */
export class WireError extends Error {
  public readonly code: ErrorCode;
  public readonly exitCode: number;
  public readonly retryable: RetryableState;
  public readonly risk: ExitRisk;
  public readonly hint?: string;
  public readonly retryArgv?: readonly string[];

  public constructor(code: ErrorCode, message: string, options: WireErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "WireError";

    const entry = ExitCodeRegistry.getByCode(code);
    this.code = code;
    this.exitCode = entry.exitCode;
    this.retryable = options.retryable !== undefined ? options.retryable : entry.retryable;
    this.risk = options.risk !== undefined ? options.risk : entry.risk;
    if (options.hint !== undefined) {
      this.hint = options.hint;
    }
    if (options.retryArgv !== undefined) {
      this.retryArgv = [...options.retryArgv];
    }
  }

  /** 将异常序列化为 stderr 专用 ErrorEnvelope */
  public toErrorEnvelope(fallbackRetryArgv: readonly string[] = []): ErrorEnvelope {
    const retryArgv =
      this.retryArgv !== undefined ? [...this.retryArgv] : [...fallbackRetryArgv];

    return {
      ok: false,
      error: {
        code: this.code,
        message: redactSecrets(this.message),
        exit_code: this.exitCode,
        ...(this.hint !== undefined ? { hint: redactSecrets(this.hint) } : {}),
        retryable: this.retryable,
        retry_argv: retryArgv,
        ...(this.risk !== undefined ? { risk: this.risk } : {}),
      },
    };
  }

  /** 将未知异常归并为标准 WireError（非 WireError 映射为 INTERNAL_ERROR / 1） */
  public static fromUnknown(
    err: unknown,
    fallbackRetryArgv: readonly string[] = [],
  ): WireError {
    if (err instanceof WireError) {
      if (err.retryArgv === undefined && fallbackRetryArgv.length > 0) {
        return new WireError(err.code, err.message, {
          hint: err.hint,
          retryable: err.retryable,
          risk: err.risk,
          retryArgv: fallbackRetryArgv,
          cause: err.cause,
        });
      }
      return err;
    }
    const rawMessage = err instanceof Error ? err.message : String(err);
    const message = redactSecrets(rawMessage || "Unknown internal error");
    return new WireError("INTERNAL_ERROR", message, {
      retryArgv: fallbackRetryArgv,
      cause: err,
    });
  }
}
