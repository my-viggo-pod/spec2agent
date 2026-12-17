import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { WireError } from "../../src/core/exit-codes.js";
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

      // 校验 NullLlmAdapter.register 脱敏与 meter 空统计
      const reg = nullAdapter.register({
        id: "n1",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "sk-null-key",
        model: "m",
      });
      expect(reg.apiKeyRedacted).toBe("***");
      expect((await nullAdapter.meter()).totals.calls).toBe(0);

      // 即使 0 Provider，非法入参也应报 INVALID_INPUT (2)
      await expect(facade.complete({ prompt: "" })).rejects.toMatchObject({
        code: "INVALID_INPUT",
        exitCode: 2,
      });
      await expect(facade.completeOptional({ prompt: "" })).rejects.toMatchObject({
        code: "INVALID_INPUT",
        exitCode: 2,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("handles completeOptional() with registered providers: success, silent degradation, and INVALID_INPUT rethrow", async () => {
    let mode: "ok" | "fail" = "ok";
    const srv = http.createServer((_req, res) => {
      if (mode === "fail") {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "overloaded" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "c1",
          object: "chat.completion",
          created: 1,
          model: "m",
          choices: [{ index: 0, message: { role: "assistant", content: "ok-opt" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
      );
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const port = (srv.address() as AddressInfo).port;

    try {
      const facade = new LlmAdapterFacade();
      facade.register({
        id: "opt-p",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "sk-opt",
        model: "m",
      });

      const okRes = await facade.completeOptional({ prompt: "hi" });
      expect(okRes.skipped).toBe(false);
      if (!okRes.skipped) {
        expect(okRes.result.text).toBe("ok-opt");
      }

      mode = "fail";
      const degradedRes = await facade.completeOptional({ prompt: "hi" });
      expect(degradedRes).toEqual({ skipped: true, reason: "LLM_UNAVAILABLE" });
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
