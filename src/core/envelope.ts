import { WireError, redactSecrets } from "./exit-codes.js";

// CLI 支持的三种输出模式
export type OutputFormat = "text" | "json" | "ndjson";

export type NdjsonRecordType = "progress" | "item" | "summary";

export type DegradedState = string | boolean | null;

export interface SuccessEnvelope<T = unknown> {
  readonly ok: true;
  readonly command: string;
  readonly schemaVersion: "1.0";
  readonly data: T;
  readonly meta: {
    readonly durationMs: number;
    readonly degraded: DegradedState;
    readonly traceId: string;
  };
}

export interface NdjsonRecord {
  readonly type: NdjsonRecordType;
  readonly [key: string]: unknown;
}

export interface OutputStreams {
  readonly stdout: Pick<NodeJS.WriteStream, "write">;
  readonly stderr: Pick<NodeJS.WriteStream, "write">;
}

export interface EmitSuccessParams<T = unknown> {
  readonly format: OutputFormat;
  readonly command: string;
  readonly data: T;
  readonly durationMs: number;
  readonly traceId: string;
  readonly textRenderer?: (data: T) => string;
  readonly ndjsonRecords?: readonly NdjsonRecord[];
  readonly ndjsonRenderer?: (data: T) => readonly NdjsonRecord[];
}

export interface EmitErrorParams {
  readonly format: OutputFormat;
  readonly error: WireError;
  readonly retryArgv?: readonly string[];
}

/**
 * Envelope-over-payload 单一真值校验：
 * 若 data 自身携带 degraded 字段，则 meta.degraded 严格镜像等于 data.degraded；否则为 null
 */
export function resolveDegraded(data: unknown): DegradedState {
  if (data !== null && typeof data === "object" && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    if ("degraded" in record && record.degraded !== undefined) {
      const value = record.degraded;
      if (typeof value === "string" || typeof value === "boolean" || value === null) {
        return value;
      }
      throw new WireError(
        "INTERNAL_ERROR",
        "Domain payload field 'degraded' must be string, boolean, or null",
      );
    }
  }
  return null;
}

const VALID_NDJSON_TYPES = new Set<string>(["progress", "item", "summary"]);

/**
 * 统一 Wire 信封格式化器：负责隔离 stdout 成功载荷与 stderr 错误输出
 */
export class EnvelopeFormatter {
  private readonly stdout: Pick<NodeJS.WriteStream, "write">;
  private readonly stderr: Pick<NodeJS.WriteStream, "write">;

  public constructor(streams?: OutputStreams) {
    this.stdout = streams?.stdout ?? process.stdout;
    this.stderr = streams?.stderr ?? process.stderr;
  }

  /** 向 stdout 输出成功响应（支持 text / json / ndjson） */
  public emitSuccess<T>(params: EmitSuccessParams<T>): void {
    const {
      format,
      command,
      data,
      durationMs,
      traceId,
      textRenderer,
      ndjsonRecords,
      ndjsonRenderer,
    } = params;

    if (format === "json") {
      const envelope: SuccessEnvelope<T> = {
        ok: true,
        command,
        schemaVersion: "1.0",
        data,
        meta: {
          durationMs,
          degraded: resolveDegraded(data),
          traceId,
        },
      };
      this.stdout.write(`${JSON.stringify(envelope)}\n`);
      return;
    }

    if (format === "ndjson") {
      const records: readonly NdjsonRecord[] = ndjsonRenderer
        ? ndjsonRenderer(data)
        : (ndjsonRecords ?? [
            {
              type: "summary",
              command,
              schemaVersion: "1.0",
              traceId,
              durationMs,
              degraded: resolveDegraded(data),
              data,
            },
          ]);

      // 先全量校验并序列化再统一写出 stdout，确保中途校验失败时 stdout 严格保持零字节
      const serializedLines: string[] = [];
      for (const record of records) {
        if (!VALID_NDJSON_TYPES.has(record.type)) {
          throw new WireError(
            "INTERNAL_ERROR",
            `Invalid NDJSON record type: ${String(record.type)}`,
          );
        }
        serializedLines.push(JSON.stringify(record));
      }

      if (serializedLines.length > 0) {
        this.stdout.write(`${serializedLines.join("\n")}\n`);
      }
      return;
    }

    const rendered = textRenderer
      ? textRenderer(data)
      : typeof data === "string"
        ? data
        : JSON.stringify(data, null, 2);
    const suffix = rendered.endsWith("\n") ? "" : "\n";
    this.stdout.write(`${rendered}${suffix}`);
  }

  /**
   * 仅向 stderr 输出错误诊断，严格保证 stdout 零字节污染：
   * - json/ndjson 模式写单行 ErrorEnvelope
   * - text 模式写人类可读错误摘要
   */
  public emitError(params: EmitErrorParams): void {
    const { format, error, retryArgv } = params;

    if (format === "json" || format === "ndjson") {
      const envelope = error.toErrorEnvelope(retryArgv);
      this.stderr.write(`${JSON.stringify(envelope)}\n`);
      return;
    }

    const lines = [
      `Error [${error.code}] (exit ${error.exitCode}): ${redactSecrets(error.message)}`,
    ];
    if (error.hint) {
      lines.push(`Hint: ${redactSecrets(error.hint)}`);
    }
    this.stderr.write(`${lines.join("\n")}\n`);
  }
}
