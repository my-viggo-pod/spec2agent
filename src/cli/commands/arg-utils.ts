import { WireError } from "../../core/exit-codes.js";

export interface FlagSpec {
  /** 取值型 flag（--name value / --name=value） */
  readonly value?: readonly string[];
  /** 布尔型 flag */
  readonly bool?: readonly string[];
}

export interface ParsedFlags {
  readonly values: Map<string, string>;
  readonly bools: Set<string>;
}

/**
 * 通用子命令 flag 解析：未知 flag / 缺值一律 INVALID_ARGUMENT（退出码 2）
 */
export function parseFlags(argv: readonly string[], spec: FlagSpec, command: string): ParsedFlags {
  const values = new Map<string, string>();
  const bools = new Set<string>();
  const valueFlags = spec.value ?? [];
  const boolFlags = spec.bool ?? [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (boolFlags.includes(token)) {
      bools.add(token);
      continue;
    }
    const flag = valueFlags.find((f) => token === f || token.startsWith(`${f}=`));
    if (!flag) {
      throw new WireError("INVALID_ARGUMENT", `Unknown flag '${token}' for ${command}`);
    }
    const eq = token.indexOf("=");
    if (eq > 0) {
      values.set(flag, token.slice(eq + 1));
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new WireError("INVALID_ARGUMENT", `Flag '${flag}' requires a value`);
    }
    values.set(flag, next);
    i += 1;
  }
  return { values, bools };
}

export function parseIntFlag(
  raw: string | undefined,
  flag: string,
  bounds?: { readonly min?: number; readonly max?: number },
): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new WireError("INVALID_ARGUMENT", `${flag} must be an integer`);
  }
  const n = Number(trimmed);
  if (!Number.isInteger(n)) {
    throw new WireError("INVALID_ARGUMENT", `${flag} must be an integer`);
  }
  if (bounds?.min !== undefined && n < bounds.min) {
    throw new WireError("INVALID_ARGUMENT", `${flag} must be >= ${bounds.min}`);
  }
  if (bounds?.max !== undefined && n > bounds.max) {
    throw new WireError("INVALID_ARGUMENT", `${flag} must be <= ${bounds.max}`);
  }
  return n;
}
