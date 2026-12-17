import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WireError } from "../../src/cli/exit-codes.js";
import { ByokLlmAdapter } from "../../src/llm/byok-adapter.js";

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

    adapter.register({
      id: "local-byok",
      baseUrl: primary.url,
      apiKey: "sk-local-test",
      model: "gpt-4o-mini",
      pricing: { inputPer1kTokens: 0.1, outputPer1kTokens: 0.2, currency: "USD" },
    });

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
});
