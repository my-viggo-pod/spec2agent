import { describe, expect, it, vi } from "vitest";
import { WireError } from "../../src/cli/exit-codes.js";
import { LlmAdapterFacade } from "../../src/llm/adapter-facade.js";
import { NullLlmAdapter } from "../../src/llm/null-adapter.js";

describe("NullLlmAdapter & LlmAdapterFacade silent degradation", () => {
  it("resolves completeOptional() silently without any network calls when no key is configured", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const facade = new LlmAdapterFacade();
      const res = await facade.completeOptional({
        prompt: "Describe screenshot",
      });

      expect(res).toEqual({
        skipped: true,
        reason: "LLM_UNAVAILABLE",
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("throws typed WireError LLM_UNAVAILABLE (exit 5, retryable true) for required calls when offline", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const facade = new LlmAdapterFacade();
      const nullAdapter = new NullLlmAdapter();

      for (const invoke of [
        () => facade.complete({ prompt: "required" }),
        () => facade.embed({ input: "required" }),
        () => nullAdapter.complete(),
        () => nullAdapter.embed(),
      ]) {
        try {
          await invoke();
          expect.unreachable("should throw LLM_UNAVAILABLE");
        } catch (err) {
          expect(err).toBeInstanceOf(WireError);
          const wireErr = err as WireError;
          expect(wireErr.code).toBe("LLM_UNAVAILABLE");
          expect(wireErr.exitCode).toBe(5);
          expect(wireErr.retryable).toBe(true);
        }
      }

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
