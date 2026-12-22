import { describe, expect, it } from "vitest";
import { EnvelopeFormatter, resolveDegraded } from "../../src/core/envelope.js";
import { WireError } from "../../src/core/exit-codes.js";

function createMemoryStreams() {
  let stdout = "";
  let stderr = "";
  return {
    streams: {
      stdout: {
        write(chunk: string | Uint8Array): boolean {
          stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
          return true;
        },
      },
      stderr: {
        write(chunk: string | Uint8Array): boolean {
          stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
          return true;
        },
      },
    },
    read: () => ({ stdout, stderr }),
  };
}

describe("EnvelopeFormatter", () => {
  it("emits valid JSON envelope and mirrors data.degraded into meta.degraded", () => {
    const { streams, read } = createMemoryStreams();
    const formatter = new EnvelopeFormatter(streams);

    formatter.emitSuccess({
      format: "json",
      command: "kb query",
      data: { queryId: "q-1", hits: [], degraded: "bm25" },
      durationMs: 12,
      traceId: "trace-123",
    });

    const { stdout, stderr } = read();
    expect(stderr).toBe("");
    const parsed = JSON.parse(stdout);
    expect(parsed).toEqual({
      ok: true,
      command: "kb query",
      schemaVersion: "1.0",
      data: { queryId: "q-1", hits: [], degraded: "bm25" },
      meta: {
        durationMs: 12,
        degraded: "bm25",
        traceId: "trace-123",
      },
    });
  });

  it("defaults meta.degraded to null when data has no degraded field", () => {
    const { streams, read } = createMemoryStreams();
    const formatter = new EnvelopeFormatter(streams);

    formatter.emitSuccess({
      format: "json",
      command: "exit-codes",
      data: [{ exitCode: 0 }],
      durationMs: 3,
      traceId: "trace-0",
    });

    const parsed = JSON.parse(read().stdout);
    expect(parsed.meta.degraded).toBeNull();
  });

  it("emits line-delimited JSON objects with valid types in ndjson mode", () => {
    const { streams, read } = createMemoryStreams();
    const formatter = new EnvelopeFormatter(streams);

    formatter.emitSuccess({
      format: "ndjson",
      command: "exit-codes",
      data: null,
      durationMs: 5,
      traceId: "t-nd",
      ndjsonRecords: [
        { type: "progress", percent: 50 },
        { type: "item", exitCode: 0 },
        { type: "summary", total: 1 },
      ],
    });

    const { stdout, stderr } = read();
    expect(stderr).toBe("");
    const lines = stdout.trim().split("\n");
    expect(lines).toHaveLength(3);
    const types = lines.map((line) => JSON.parse(line).type);
    expect(types).toEqual(["progress", "item", "summary"]);
  });

  it("emits readable text in text mode", () => {
    const { streams, read } = createMemoryStreams();
    const formatter = new EnvelopeFormatter(streams);

    formatter.emitSuccess({
      format: "text",
      command: "exit-codes",
      data: { count: 10 },
      durationMs: 2,
      traceId: "t-txt",
      textRenderer: (d) => `Total: ${d.count}`,
    });

    expect(read()).toEqual({ stdout: "Total: 10\n", stderr: "" });
  });

  it("writes ErrorEnvelope to stderr with zero stdout bytes in structured modes", () => {
    const { streams, read } = createMemoryStreams();
    const formatter = new EnvelopeFormatter(streams);

    formatter.emitError({
      format: "json",
      error: new WireError("NOT_IMPLEMENTED", "parse is scheduled for Wave 1", {
        hint: "Use --dry-run to inspect the planned execution",
      }),
      retryArgv: ["spec2agent", "parse", "--json"],
    });

    const { stdout, stderr } = read();
    expect(stdout).toBe("");
    const parsed = JSON.parse(stderr);
    expect(parsed).toEqual({
      ok: false,
      error: {
        code: "NOT_IMPLEMENTED",
        message: "parse is scheduled for Wave 1",
        exit_code: 9,
        hint: "Use --dry-run to inspect the planned execution",
        retryable: false,
        retry_argv: ["spec2agent", "parse", "--json"],
        risk: "low",
      },
    });
  });

  it("writes readable text (not JSON) to stderr with zero stdout bytes in text mode", () => {
    const { streams, read } = createMemoryStreams();
    const formatter = new EnvelopeFormatter(streams);

    formatter.emitError({
      format: "text",
      error: new WireError("INVALID_ARGUMENT", "Conflicting flags", {
        hint: "Pass only one of --json or --ndjson",
      }),
    });

    const { stdout, stderr } = read();
    expect(stdout).toBe("");
    expect(stderr).toContain("INVALID_ARGUMENT");
    expect(stderr).toContain("Hint: Pass only one of --json or --ndjson");
    expect(() => JSON.parse(stderr)).toThrow();
  });

  it("rejects invalid degraded type and prevents partial stdout writes on invalid ndjson records", () => {
    expect(() => resolveDegraded({ degraded: { nested: true } })).toThrow(WireError);

    const { streams, read } = createMemoryStreams();
    const formatter = new EnvelopeFormatter(streams);

    expect(() =>
      formatter.emitSuccess({
        format: "ndjson",
        command: "demo",
        data: { ok: true },
        durationMs: 1,
        traceId: "t-bad-ndjson",
        ndjsonRecords: [
          { type: "item", n: 1 },
          { type: "invalid" as unknown as "item", n: 2 },
        ],
      }),
    ).toThrow(WireError);
    // 预检必须在写 stdout 前抛出，保证零字节污染
    expect(read().stdout).toBe("");

    formatter.emitSuccess({
      format: "ndjson",
      command: "demo",
      data: { value: 99 },
      durationMs: 2,
      traceId: "t-default-ndjson",
    });
    const summary = JSON.parse(read().stdout.trim());
    expect(summary.type).toBe("summary");
    expect(summary.data).toEqual({ value: 99 });

    const textStreams = createMemoryStreams();
    new EnvelopeFormatter(textStreams.streams).emitSuccess({
      format: "text",
      command: "demo",
      data: { raw: "fallback" },
      durationMs: 1,
      traceId: "t-text-fallback",
    });
    expect(JSON.parse(textStreams.read().stdout)).toEqual({ raw: "fallback" });
  });
});
