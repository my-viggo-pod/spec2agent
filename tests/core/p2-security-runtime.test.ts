import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultDispatcher } from "../../src/cli/main.js";
import { redactSecrets } from "../../src/core/exit-codes.js";
import { isPrivateOrLoopbackHost } from "../../src/core/network-guard.js";
import { parseStoredJson } from "../../src/knowledge/driver/sqlite-schema.js";
import { startSelfMcpHttpServer } from "../../src/mcp/transports.js";
import { startLocalMockServer } from "../../src/verification/mock-server.js";
import { buildOfflinePreviewHtml } from "../../src/verification/preview-builder.js";
import type { MockBundle } from "../../src/verification/types.js";

const closables: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closables.length > 0) {
    const close = closables.pop();
    if (close) await close();
  }
});

const SAMPLE_BUNDLE: MockBundle = {
  schemaVersion: "1.0",
  apiTitle: "Test API",
  apiVersion: "1.0.0",
  endpointCount: 1,
  mockSetsPerEndpoint: 1,
  contentHash: "sha256:test",
  endpoints: [
    {
      operationId: "getPing",
      method: "GET",
      path: "/v1/ping",
      tag: "system",
      summary: "Ping",
      parameters: [],
      scenarios: [
        {
          kind: "200",
          statusCode: 200,
          contentType: "application/json",
          body: { ok: true },
          source: "default",
        },
      ],
    },
  ],
};

describe("P2 security & runtime hardening", () => {
  it("SEC-04: redactSecrets scrubs common key/value, JSON secret fields, and non-Bearer Authorization headers", () => {
    const raw =
      'api_key=abc123456 "apiKey": "my-secret-key" password=hunter2 secret=topsecret Authorization: Basic dXNlcjpwYXNz';
    const redacted = redactSecrets(raw);
    expect(redacted).not.toContain("abc123456");
    expect(redacted).not.toContain("my-secret-key");
    expect(redacted).not.toContain("hunter2");
    expect(redacted).not.toContain("topsecret");
    expect(redacted).not.toContain("dXNlcjpwYXNz");
    expect(redacted).toContain("[REDACTED]");
  });

  it("SEC-10: isPrivateOrLoopbackHost blocks RFC 2544 benchmark and RFC 5737 documentation IPv4 ranges", () => {
    for (const ip of ["198.18.0.1", "198.19.255.254", "192.0.2.1", "198.51.100.1", "203.0.113.1"]) {
      expect(isPrivateOrLoopbackHost(ip)).toBe(true);
    }
    expect(isPrivateOrLoopbackHost("198.20.0.1")).toBe(false);
  });

  it("F-02: parseStoredJson parses valid JSON and throws non-retryable KB_UNAVAILABLE on corruption", () => {
    expect(parseStoredJson<{ a: number }>('{"a":1}', "chunks.metadata_json", "c-1")).toEqual({ a: 1 });
    try {
      parseStoredJson("{bad-json", "chunks.metadata_json", "c-bad");
      expect.unreachable("Expected WireError");
    } catch (err) {
      expect(err).toMatchObject({
        code: "KB_UNAVAILABLE",
        retryable: false,
      });
    }
  });

  it("SEC-06 & COV-07: preview HTML includes CSP meta, http(s) URL guard, and aria-label accessibility attributes", () => {
    const preview = buildOfflinePreviewHtml(SAMPLE_BUNDLE, { lang: "en" });
    expect(preview.html).toContain('http-equiv="Content-Security-Policy"');
    expect(preview.html).toContain("Only http(s) URLs are allowed");
    expect(preview.html).toContain('aria-label="Filter endpoints"');
    expect(preview.html).toContain('aria-label="Request URL for getPing"');
    expect(preview.html).toContain('aria-label="Mock response status for getPing"');
  });

  it("SEC-08: mock server restricts CORS to loopback/null origins and never emits wildcard *", async () => {
    const srv = await startLocalMockServer({ bundle: SAMPLE_BUNDLE, port: 0 });
    closables.push(() => srv.close());

    const evilRes = await fetch(`${srv.url}/v1/ping`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(evilRes.status).toBe(200);
    expect(evilRes.headers.get("access-control-allow-origin")).toBeNull();

    const loopbackRes = await fetch(`${srv.url}/v1/ping`, {
      headers: { Origin: "http://127.0.0.1:4000" },
    });
    expect(loopbackRes.status).toBe(200);
    expect(loopbackRes.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:4000");

    const fileRes = await fetch(`${srv.url}/v1/ping`, {
      headers: { Origin: "null" },
    });
    expect(fileRes.headers.get("access-control-allow-origin")).toBe("null");
  });

  it("SEC-03: MCP HTTP server rejects non-loopback Host/Origin with 403 and enforces rate limit with 429", async () => {
    const srv = await startSelfMcpHttpServer({
      dispatcher: createDefaultDispatcher(),
      workdir: process.cwd(),
      transport: "http",
      port: 0,
      authToken: "p2-test-token",
      rateLimitPerMinute: 2,
    });
    closables.push(() => srv.close());

    // 1. Non-loopback Origin -> 403
    const badOrigin = await fetch(srv.url, {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        Authorization: "Bearer p2-test-token",
      },
      body: "{}",
    });
    expect(badOrigin.status).toBe(403);

    // 2. Non-loopback Host (DNS rebinding) -> 403
    const badHostStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: srv.port,
          path: "/mcp",
          method: "POST",
          headers: {
            Host: "rebind.evil.example",
            Authorization: "Bearer p2-test-token",
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end("{}");
    });
    expect(badHostStatus).toBe(403);

    // 3. Rate limit (2 req/min): 1st & 2nd reach auth check (401 without token), 3rd gets 429
    const r1 = await fetch(srv.url, { method: "POST", body: "{}" });
    const r2 = await fetch(srv.url, { method: "POST", body: "{}" });
    const r3 = await fetch(srv.url, { method: "POST", body: "{}" });
    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(429);
    expect(r3.headers.get("retry-after")).toBeTruthy();
  });
});
