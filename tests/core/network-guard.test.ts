import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  PinnedResponseSizeError,
  extractMappedIpv4,
  isLoopbackHost,
  isMetadataOrLinkLocalHost,
  isPrivateOrLoopbackHost,
  pinnedHttpRequest,
  stripIpv6Brackets,
  validateRemoteHostForSsrf,
} from "../../src/core/network-guard.js";

const closables: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closables.length > 0) {
    const close = closables.pop();
    if (close) await close();
  }
});

describe("core/network-guard", () => {
  it("normalizes IPv6 brackets, casing, and trailing dots", () => {
    expect(stripIpv6Brackets("[::1]")).toBe("::1");
    expect(stripIpv6Brackets("Example.COM.")).toBe("example.com");
    expect(stripIpv6Brackets(" [::FFFF:127.0.0.1]. ")).toBe("::ffff:127.0.0.1");
  });

  it("extracts embedded IPv4 addresses from IPv4-mapped, IPv4-compatible, NAT64, and 6to4 IPv6 literals", () => {
    expect(extractMappedIpv4("::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(extractMappedIpv4("::ffff:7f00:1")).toBe("127.0.0.1");
    expect(extractMappedIpv4("::169.254.169.254")).toBe("169.254.169.254");
    expect(extractMappedIpv4("64:ff9b::10.0.0.1")).toBe("10.0.0.1");
    expect(extractMappedIpv4("2002:c0a8:0101::")).toBe("192.168.1.1");
    expect(extractMappedIpv4("::1")).toBeNull();
    expect(extractMappedIpv4("::")).toBeNull();
    expect(extractMappedIpv4("127.0.0.1")).toBeNull();
  });

  it("classifies cloud metadata, link-local, loopback, and private network hosts", () => {
    for (const meta of [
      "169.254.169.254",
      "::ffff:169.254.169.254",
      "metadata.google.internal",
      "metadata.azure.internal",
      "fd00:ec2::254",
      "fe80::1",
      "fe80::1%eth0",
    ]) {
      expect(isMetadataOrLinkLocalHost(meta)).toBe(true);
    }
    expect(isMetadataOrLinkLocalHost("8.8.8.8")).toBe(false);

    for (const lb of [
      "localhost",
      "api.localhost",
      "127.0.0.1",
      "127.255.255.254",
      "::1",
      "[::1]",
      "0:0:0:0:0:0:0:1",
      "::ffff:127.0.0.1",
    ]) {
      expect(isLoopbackHost(lb)).toBe(true);
    }
    expect(isLoopbackHost("10.0.0.1")).toBe(false);

    for (const priv of [
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "100.64.0.1",
      "0.0.0.0",
      "fc00::1",
      "fd12::1",
      "ff02::1",
      "64:ff9b::192.168.1.1",
    ]) {
      expect(isPrivateOrLoopbackHost(priv)).toBe(true);
    }
    expect(isPrivateOrLoopbackHost("172.32.0.1")).toBe(false);
    expect(isPrivateOrLoopbackHost("1.1.1.1")).toBe(false);
  });

  it("validateRemoteHostForSsrf enforces fail-closed SSRF policy and returns pinned IP/family", async () => {
    expect((await validateRemoteHostForSsrf("")).allowed).toBe(false);
    expect((await validateRemoteHostForSsrf("169.254.169.254", { allowLoopback: true })).allowed).toBe(false);
    expect((await validateRemoteHostForSsrf("metadata.google.internal", { allowLoopback: true })).allowed).toBe(false);
    expect((await validateRemoteHostForSsrf("10.0.0.5", { allowLoopback: true })).allowed).toBe(false);
    expect((await validateRemoteHostForSsrf("127.0.0.1")).allowed).toBe(false);

    const lbAllowed = await validateRemoteHostForSsrf("127.0.0.1", { allowLoopback: true });
    expect(lbAllowed).toEqual({
      allowed: true,
      resolvedAddress: "127.0.0.1",
      resolvedFamily: 4,
    });

    const lbV6Allowed = await validateRemoteHostForSsrf("[::1]", { allowLoopback: true });
    expect(lbV6Allowed).toEqual({
      allowed: true,
      resolvedAddress: "::1",
      resolvedFamily: 6,
    });

    const publicV4 = await validateRemoteHostForSsrf("1.1.1.1");
    expect(publicV4).toEqual({
      allowed: true,
      resolvedAddress: "1.1.1.1",
      resolvedFamily: 4,
    });
  });

  it("pinnedHttpRequest pins TCP connection to resolved IP, preserves Host header, blocks auto-redirect, and enforces maxBytes", async () => {
    let seenHost = "";
    let seenBody = "";
    const srv = http.createServer((req, res) => {
      seenHost = req.headers.host ?? "";
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        seenBody = Buffer.concat(chunks).toString("utf8");
        if (req.url === "/redirect") {
          res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
          res.end();
          return;
        }
        if (req.url === "/large-declared") {
          const payload = "x".repeat(256);
          res.writeHead(200, { "content-length": String(payload.length) });
          res.end(payload);
          return;
        }
        if (req.url === "/large-stream") {
          res.writeHead(200, { "content-type": "text/plain" });
          res.write("a".repeat(80));
          res.end("b".repeat(80));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    closables.push(() => new Promise<void>((resolve) => srv.close(() => resolve())));
    const port = (srv.address() as { port: number }).port;

    // 1. 使用不可解析域名 + 钉扎 IP 127.0.0.1，验证不触发二次 DNS 解析且 Host 头保持原始域名
    const okRes = await pinnedHttpRequest({
      url: new URL(`http://pinned.test.invalid:${port}/echo`),
      resolvedAddress: "127.0.0.1",
      resolvedFamily: 4,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hello: "world" }),
      maxBytes: 1024,
    });
    expect(okRes.status).toBe(200);
    expect(seenHost).toBe(`pinned.test.invalid:${port}`);
    expect(seenBody).toBe(JSON.stringify({ hello: "world" }));
    expect(JSON.parse(new TextDecoder().decode(okRes.body))).toEqual({ ok: true });

    // 2. 302 重定向不会自动跟随
    const redirRes = await pinnedHttpRequest({
      url: new URL(`http://pinned.test.invalid:${port}/redirect`),
      resolvedAddress: "127.0.0.1",
      resolvedFamily: 4,
      maxBytes: 1024,
    });
    expect(redirRes.status).toBe(302);
    expect(redirRes.headers.location).toBe("http://169.254.169.254/latest/meta-data/");

    // 3. Content-Length 超限与流式分块超限均抛出 PinnedResponseSizeError
    await expect(
      pinnedHttpRequest({
        url: new URL(`http://pinned.test.invalid:${port}/large-declared`),
        resolvedAddress: "127.0.0.1",
        resolvedFamily: 4,
        maxBytes: 64,
      }),
    ).rejects.toBeInstanceOf(PinnedResponseSizeError);

    await expect(
      pinnedHttpRequest({
        url: new URL(`http://pinned.test.invalid:${port}/large-stream`),
        resolvedAddress: "127.0.0.1",
        resolvedFamily: 4,
        maxBytes: 64,
      }),
    ).rejects.toBeInstanceOf(PinnedResponseSizeError);
  });
});
