import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WireError } from "../../src/core/exit-codes.js";
import { ByokLlmAdapter } from "../../src/llm/byok-adapter.js";
import type { UsageMeterStore } from "../../src/llm/contract.js";

interface MockServerHandle {
  url: string;
  close: () => Promise<void>;
  requests: number;
}

async function startMockOpenAiServer(
  handler: (
    reqUrl: string,
    body: Record<string, unknown>,
    res: http.ServerResponse,
  ) => void,
): Promise<MockServerHandle> {
  const handle: MockServerHandle = {
    url: "",
    requests: 0,
    close: async () => {},
  };

  const server = http.createServer((req, res) => {
    handle.requests += 1;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      handler(req.url ?? "/", parsed, res);
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address() as AddressInfo;
  handle.url = `http://127.0.0.1:${addr.port}/v1`;
  handle.close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

  return handle;
}

const activeServers: MockServerHandle[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close();
  }
});

describe("ByokLlmAdapter (Vercel AI SDK + ordered failover)", () => {
  it("completes text via local OpenAI-compatible provider and records usage with pricing (TC-20 BYOK core)", async () => {
    const primary = await startMockOpenAiServer((reqUrl, body, res) => {
      if (reqUrl.endsWith("/chat/completions")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion",
            created: 1700000000,
            model: body.model,
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "Hello from local BYOK!" },
                finish_reason: "stop",
              },
            ],
            usage: {
              prompt_tokens: 120,
              completion_tokens: 30,
              total_tokens: 150,
            },
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    activeServers.push(primary);

    const adapter = new ByokLlmAdapter({
      traceIdGenerator: () => "trace-byok-1",
    });

    const registered = adapter.register({
      id: "local-byok",
      baseUrl: primary.url,
      apiKey: "sk-local-test-secret",
      model: "gpt-4o-mini",
      pricing: { inputPer1kTokens: 0.1, outputPer1kTokens: 0.2, currency: "USD" },
    });
    expect(registered.apiKeyRedacted).toBe("***");
    expect("apiKey" in registered).toBe(false);
    expect(adapter.listProviders()[0]?.apiKeyRedacted).toBe("***");

    const out = await adapter.complete({ prompt: "Say hello" });
    expect(out.text).toBe("Hello from local BYOK!");
    expect(out.traceId).toBe("trace-byok-1");
    expect(out.tenant).toBe("local");
    expect(out.usage).toEqual({ promptTokens: 120, completionTokens: 30 });
    expect(out.estimatedCost).toBeCloseTo(0.018, 6);

    const meter = await adapter.meter({ tenant: "local" });
    expect(meter.totals.calls).toBe(1);
    expect(meter.totals.promptTokens).toBe(120);
    expect(meter.totals.completionTokens).toBe(30);
  });

  it("fails over in configured priority order when primary returns HTTP 503", async () => {
    const failingPrimary = await startMockOpenAiServer((_url, _body, res) => {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Upstream overloaded" } }));
    });
    const healthyBackup = await startMockOpenAiServer((_url, body, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-2",
          object: "chat.completion",
          created: 1700000001,
          model: body.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Recovered on backup" },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 40,
            completion_tokens: 10,
            total_tokens: 50,
          },
        }),
      );
    });
    activeServers.push(failingPrimary, healthyBackup);

    const adapter = new ByokLlmAdapter();
    adapter.register({
      id: "backup",
      baseUrl: healthyBackup.url,
      apiKey: "sk-backup",
      model: "backup-model",
      priority: 20,
    });
    adapter.register({
      id: "primary",
      baseUrl: failingPrimary.url,
      apiKey: "sk-primary",
      model: "primary-model",
      priority: 10,
    });

    const res = await adapter.complete({ prompt: "Trigger failover" });
    expect(failingPrimary.requests).toBe(1);
    expect(healthyBackup.requests).toBe(1);
    expect(res.providerId).toBe("backup");
    expect(res.text).toBe("Recovered on backup");
  });

  it("creates embeddings via local OpenAI-compatible provider and meters tokens", async () => {
    const embedServer = await startMockOpenAiServer((reqUrl, body, res) => {
      if (reqUrl.endsWith("/embeddings")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            model: body.model,
            data: [{ object: "embedding", index: 0, embedding: [0.25, 0.5, 0.75] }],
            usage: { prompt_tokens: 18, total_tokens: 18 },
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    activeServers.push(embedServer);

    const adapter = new ByokLlmAdapter();
    adapter.register({
      id: "embed-local",
      baseUrl: embedServer.url,
      apiKey: "sk-embed",
      model: "chat-unused",
      embeddingModel: "text-embedding-3-small",
    });

    const res = await adapter.embed({ input: "GET /v1/orders" });
    expect(res.embeddings).toEqual([[0.25, 0.5, 0.75]]);
    expect(res.usage.promptTokens).toBe(18);
    expect(res.model).toBe("text-embedding-3-small");

    const summary = await adapter.meter();
    expect(summary.totals.calls).toBe(1);
    expect(summary.totals.promptTokens).toBe(18);
  });

  it("throws WireError LLM_UNAVAILABLE (exit 5, retryable true) when all providers fail", async () => {
    const down = await startMockOpenAiServer((_url, _body, res) => {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Server down" } }));
    });
    activeServers.push(down);

    const adapter = new ByokLlmAdapter();
    adapter.register({
      id: "broken",
      baseUrl: down.url,
      apiKey: "sk-broken",
      model: "m1",
    });

    try {
      await adapter.complete({ prompt: "Must fail" });
      expect.unreachable("should throw LLM_UNAVAILABLE");
    } catch (err) {
      expect(err).toBeInstanceOf(WireError);
      const wireErr = err as WireError;
      expect(wireErr.code).toBe("LLM_UNAVAILABLE");
      expect(wireErr.exitCode).toBe(5);
      expect(wireErr.retryable).toBe(true);
    }
  });

  it("enforces baseUrl HTTP/SSRF guards, scopes failedAuthKeys to baseUrl+apiKey, isolates metering failures, and covers embedMany/messages", async () => {
    const adapter = new ByokLlmAdapter();

    // 1. 拒绝非 HTTP 协议、userinfo 与云元数据地址，及非 local 租户下的内网回环地址
    for (const badUrl of [
      "file:///etc/passwd",
      "ftp://example.com/v1",
      "https://user:pass@example.com/v1",
      "http://169.254.169.254/latest/meta-data",
      "http://metadata.google.internal/computeMetadata/v1",
    ]) {
      expect(() =>
        adapter.register({ id: "bad", baseUrl: badUrl, apiKey: "sk-12345678", model: "m" }),
      ).toThrow(WireError);
    }
    expect(() =>
      adapter.register({
        id: "bad-tenant",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "sk-12345678",
        model: "m",
        tenant: "acme",
      }),
    ).toThrow(WireError);

    // 2. 拒绝 { prompt, messages: [] }
    await expect(adapter.complete({ prompt: "hi", messages: [] })).rejects.toMatchObject({
      code: "INVALID_INPUT",
      exitCode: 2,
    });

    // 3. 401 仅跳过同 baseUrl+apiKey；不同 baseUrl 共用占位 key "ollama" 不被误杀；错误信息脱敏 apiKey
    const authFail = await startMockOpenAiServer((_url, _body, res) => {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid key Bearer sk-secret-placeholder-1234" } }));
    });
    const secondWithSamePlaceholder = await startMockOpenAiServer((reqUrl, body, res) => {
      if (reqUrl.endsWith("/chat/completions")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: "c-msg",
            object: "chat.completion",
            created: 1,
            model: body.model,
            choices: [{ index: 0, message: { role: "assistant", content: "messages-ok" }, finish_reason: "stop" }],
          }),
        );
        return;
      }
      if (reqUrl.endsWith("/embeddings")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            model: body.model,
            data: [
              { object: "embedding", index: 0, embedding: [1, 2] },
              { object: "embedding", index: 1, embedding: [3, 4] },
            ],
            usage: { prompt_tokens: 9, total_tokens: 9 },
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    activeServers.push(authFail, secondWithSamePlaceholder);

    const multi = new ByokLlmAdapter();
    multi.register({
      id: "p-auth-1",
      baseUrl: authFail.url,
      apiKey: "ollama",
      model: "m1",
      priority: 1,
    });
    multi.register({
      id: "p-auth-dup-endpoint",
      baseUrl: authFail.url,
      apiKey: "ollama",
      model: "m1",
      priority: 2,
    });
    multi.register({
      id: "p-diff-endpoint",
      baseUrl: secondWithSamePlaceholder.url,
      apiKey: "ollama",
      model: "m2",
      priority: 3,
    });

    // messages[] 补全 + 缺失 usage 时标记 estimated: true + 同 URL+key 第二条跳过只打 1 次 authFail
    const msgRes = await multi.complete({
      messages: [{ role: "user", content: "hello" }],
    });
    expect(authFail.requests).toBe(1);
    expect(msgRes.text).toBe("messages-ok");
    expect(msgRes.usage).toEqual({ promptTokens: 0, completionTokens: 0, estimated: true });

    // embed failover + embedMany 数组输入
    const embedRes = await multi.embed({ input: ["a", "b"] });
    expect(embedRes.embeddings).toEqual([[1, 2], [3, 4]]);

    // providerId 过滤精确匹配
    await expect(
      multi.complete({ prompt: "x", providerId: "nonexistent" }),
    ).rejects.toMatchObject({ code: "LLM_UNAVAILABLE", exitCode: 5 });

    // 错误消息不得泄漏 apiKey
    const leakTest = new ByokLlmAdapter();
    leakTest.register({
      id: "leak-p",
      baseUrl: authFail.url,
      apiKey: "sk-secret-placeholder-1234",
      model: "m",
    });
    try {
      await leakTest.complete({ prompt: "x" });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain("sk-secret-placeholder-1234");
    }

    // usageStore.record 失败不得引发重复 failover LLM 调用
    const failingStore: UsageMeterStore = {
      async record() {
        throw new Error("meter write failed");
      },
      async query() {
        return {
          totals: { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: 0 },
          byModel: {},
          byTenant: {},
          records: [],
        };
      },
    };
    const beforeReqs = secondWithSamePlaceholder.requests;
    const meteredAdapter = new ByokLlmAdapter({ usageStore: failingStore });
    meteredAdapter.register({
      id: "s1",
      baseUrl: secondWithSamePlaceholder.url,
      apiKey: "sk-111",
      model: "m2",
      priority: 1,
    });
    meteredAdapter.register({
      id: "s2",
      baseUrl: secondWithSamePlaceholder.url,
      apiKey: "sk-222",
      model: "m2",
      priority: 2,
    });
    await expect(meteredAdapter.complete({ prompt: "once" })).rejects.toThrow(/meter write failed/);
    expect(secondWithSamePlaceholder.requests).toBe(beforeReqs + 1);
  });
});
