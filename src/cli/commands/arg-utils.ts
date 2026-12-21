import { WireError } from "../../core/exit-codes.js";
import type { RagDriverKind } from "../../knowledge/driver/driver-factory.js";

export interface FlagSpec {
  /** 取值型 flag（--name value / --name=value） */
  readonly value?: readonly string[];
  /** 布尔型 flag */
  readonly bool?: readonly string[];
  /** 短参数别名映射，例如 { "-i": "--input", "-o": "--output" }（兼容紧凑形式 -i<val>） */
  readonly aliases?: Readonly<Record<string, string>>;
  /** 未知参数时的 CLI Usage 提示 */
  readonly hint?: string;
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
  const aliases = spec.aliases ?? {};
  const aliasKeys = Object.keys(aliases);

  const isKnownFlagToken = (t: string): boolean =>
    t.startsWith("--") || aliasKeys.includes(t);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    const mappedAlias = aliases[token];
    const resolvedToken = mappedAlias ?? token;

    if (boolFlags.includes(resolvedToken)) {
      bools.add(resolvedToken);
      continue;
    }

    // 兼容紧凑短参数形式（如 -iinput.md / -oout）
    const attachedAlias =
      mappedAlias === undefined
        ? aliasKeys.find((k) => k.length === 2 && token.startsWith(k) && token.length > 2)
        : undefined;
    if (attachedAlias) {
      const targetFlag = aliases[attachedAlias]!;
      if (valueFlags.includes(targetFlag)) {
        values.set(targetFlag, token.slice(2));
        continue;
      }
    }

    const flag = valueFlags.find((f) => resolvedToken === f || resolvedToken.startsWith(`${f}=`));
    if (!flag) {
      throw new WireError(
        "INVALID_ARGUMENT",
        `Unknown flag '${token}' for ${command}`,
        spec.hint ? { hint: spec.hint } : undefined,
      );
    }

    const eq = resolvedToken.indexOf("=");
    if (eq > 0) {
      values.set(flag, resolvedToken.slice(eq + 1));
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || isKnownFlagToken(next)) {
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

export function parseEnumFlag<T extends string>(
  raw: string | undefined,
  flag: string,
  allowed: readonly T[],
  defaultValue: T,
  errorPrefix = "Invalid",
): T {
  if (raw === undefined) return defaultValue;
  if ((allowed as readonly string[]).includes(raw)) {
    return raw as T;
  }
  const listText =
    allowed.length > 2
      ? `${allowed.slice(0, -1).join(", ")}, or ${allowed[allowed.length - 1]}`
      : allowed.join(" or ");
  throw new WireError("INVALID_ARGUMENT", `${errorPrefix} ${flag} '${raw}'. Expected ${listText}`);
}

export function parseCsvFlag(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function parseDriverKind(raw: string | undefined): RagDriverKind {
  const val = raw ?? "auto";
  if (val !== "auto" && val !== "weknora-lite" && val !== "local-sqlite") {
    throw new WireError("INVALID_ARGUMENT", `Unknown --driver '${val}'`);
  }
  return val;
}

/**
 * 统一阻塞等待 SIGINT/SIGTERM（可选监听 stdin EOF 或外部关闭 Promise）
 */
export function waitForShutdownSignal(
  extraPromises: readonly Promise<void>[] = [],
  watchStdinEof = false,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const signals: readonly NodeJS.Signals[] =
    platform === "win32" ? ["SIGINT", "SIGBREAK", "SIGTERM"] : ["SIGINT", "SIGTERM"];
  return new Promise<void>((resolve) => {
    let settled = false;
    const onStop = () => {
      if (settled) return;
      settled = true;
      for (const sig of signals) {
        process.off(sig, onStop);
      }
      if (watchStdinEof) {
        process.stdin.off("end", onStop);
        process.stdin.off("close", onStop);
      }
      resolve();
    };
    for (const sig of signals) {
      process.on(sig, onStop);
    }
    if (watchStdinEof) {
      process.stdin.on("end", onStop);
      process.stdin.on("close", onStop);
    }
    for (const p of extraPromises) {
      void p.then(onStop, onStop);
    }
  });
}
