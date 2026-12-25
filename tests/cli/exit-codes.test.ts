import { describe, expect, it } from "vitest";
import {
  type ErrorCode,
  ExitCodeRegistry,
  WireError,
  redactSecrets,
} from "../../src/core/exit-codes.js";

describe("ExitCodeRegistry & WireError", () => {
  it("exposes unique canonical exit codes 0 through 9", () => {
    const entries = ExitCodeRegistry.list();
    expect(entries).toHaveLength(10);

    const exitCodes = entries.map((e) => e.exitCode);
    expect(exitCodes).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(new Set(exitCodes).size).toBe(10);

    const allNames = new Set<string>();
    for (const entry of entries) {
      expect(allNames.has(entry.code)).toBe(false);
      allNames.add(entry.code);
      for (const alias of entry.aliases) {
        expect(allNames.has(alias)).toBe(false);
        allNames.add(alias);
      }
    }
  });

  it("maps aliases and tri-state retryable/risk semantics accurately", () => {
    expect(ExitCodeRegistry.resolveExitCode("OK")).toBe(0);
    expect(ExitCodeRegistry.getByCode("OK").retryable).toBeNull();
    expect(ExitCodeRegistry.getByCode("OK").risk).toBe("none");

    expect(ExitCodeRegistry.resolveExitCode("INTERNAL_ERROR")).toBe(1);
    expect(ExitCodeRegistry.getByCode("INTERNAL_ERROR").retryable).toBeNull();
    expect(ExitCodeRegistry.getByCode("INTERNAL_ERROR").risk).toBe("high");

    expect(ExitCodeRegistry.resolveExitCode("INVALID_ARGUMENT")).toBe(2);
    expect(ExitCodeRegistry.resolveExitCode("INVALID_INPUT")).toBe(2);
    expect(ExitCodeRegistry.getByCode("INVALID_INPUT").retryable).toBe(false);
    expect(ExitCodeRegistry.getByCode("INVALID_INPUT").risk).toBe("low");

    expect(ExitCodeRegistry.resolveExitCode("UNSUPPORTED_FORMAT")).toBe(3);
    expect(ExitCodeRegistry.resolveExitCode("PARSE_FAILED")).toBe(3);

    expect(ExitCodeRegistry.resolveExitCode("KB_UNAVAILABLE")).toBe(4);
    expect(ExitCodeRegistry.getByCode("KB_UNAVAILABLE").retryable).toBe(true);

    expect(ExitCodeRegistry.resolveExitCode("LLM_UNAVAILABLE")).toBe(5);
    expect(ExitCodeRegistry.getByCode("LLM_UNAVAILABLE").retryable).toBe(true);

    expect(ExitCodeRegistry.resolveExitCode("GATE_BLOCKED")).toBe(6);
    expect(ExitCodeRegistry.getByCode("GATE_BLOCKED").retryable).toBe(false);

    expect(ExitCodeRegistry.resolveExitCode("WORKER_TIMEOUT")).toBe(7);
    expect(ExitCodeRegistry.getByCode("WORKER_TIMEOUT").retryable).toBe(true);

    expect(ExitCodeRegistry.resolveExitCode("AUTH_REQUIRED")).toBe(8);
    expect(ExitCodeRegistry.resolveExitCode("PERMISSION_DENIED")).toBe(8);
    expect(ExitCodeRegistry.getByCode("PERMISSION_DENIED").risk).toBe("high");

    expect(ExitCodeRegistry.resolveExitCode("NOT_IMPLEMENTED")).toBe(9);
    expect(ExitCodeRegistry.getByCode("NOT_IMPLEMENTED").retryable).toBe(false);
  });

  it("serializes WireError into ErrorEnvelope and converts unknown errors to INTERNAL_ERROR", () => {
    const err = new WireError("KB_UNAVAILABLE", "WeKnora-lite is stopped", {
      hint: "Run spec2agent kb sync first",
      retryArgv: ["spec2agent", "kb", "query", "--json"],
    });

    expect(err.toErrorEnvelope()).toEqual({
      ok: false,
      error: {
        code: "KB_UNAVAILABLE",
        message: "WeKnora-lite is stopped",
        exit_code: 4,
        hint: "Run spec2agent kb sync first",
        retryable: true,
        retry_argv: ["spec2agent", "kb", "query", "--json"],
        risk: "medium",
      },
    });

    const unknown = WireError.fromUnknown(new Error("boom"), ["spec2agent", "parse"]);
    expect(unknown.code).toBe("INTERNAL_ERROR");
    expect(unknown.exitCode).toBe(1);
    expect(unknown.retryable).toBeNull();
    expect(unknown.toErrorEnvelope().error.retry_argv).toEqual(["spec2agent", "parse"]);

    const nonError = WireError.fromUnknown("plain string error");
    expect(nonError.code).toBe("INTERNAL_ERROR");
    expect(nonError.message).toBe("plain string error");

    expect(ExitCodeRegistry.getByExitCode(5)?.code).toBe("LLM_UNAVAILABLE");
    expect(ExitCodeRegistry.getByExitCode(99)).toBeUndefined();
    expect(() => ExitCodeRegistry.getByCode("NO_SUCH" as ErrorCode)).toThrow();
    expect(
      redactSecrets("Bearer tok123 sk-1234567890abcd https://u:p@host/v1", ["my-secret"]),
    ).toBe("Bearer [REDACTED] [REDACTED] https://[REDACTED]@host/v1");
  });
});
