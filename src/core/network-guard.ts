import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

/**
 * 去除 IPv6 主机名方括号、尾随点号并转小写
 */
export function stripIpv6Brackets(host: string): string {
  const trimmed = host.trim().toLowerCase().replace(/\.+$/, "");
  const unbracketed =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1)
      : trimmed;
  return unbracketed.replace(/\.+$/, "");
}

/**
 * 将 IPv6 字面量（含 :: 压缩与尾部点分 IPv4）解析为 16 字节数组
 */
function parseIpv6Bytes(host: string): Uint8Array | null {
  const normalized = stripIpv6Brackets(host);
  if (!normalized.includes(":")) return null;
  // 去除 IPv6 zone index（如 fe80::1%eth0）
  const zoneIdx = normalized.indexOf("%");
  const clean = zoneIdx >= 0 ? normalized.slice(0, zoneIdx) : normalized;
  if (isIP(clean) !== 6) return null;

  let working = clean;
  // 处理尾部内嵌 IPv4（如 ::ffff:127.0.0.1 或 ::169.254.169.254）
  const lastColon = working.lastIndexOf(":");
  if (lastColon >= 0 && working.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4Octets(working.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = working.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;

  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    const val = Number.parseInt(groups[i]!, 16);
    if (!Number.isInteger(val) || val < 0 || val > 0xffff) return null;
    bytes[i * 2] = (val >> 8) & 0xff;
    bytes[i * 2 + 1] = val & 0xff;
  }
  return bytes;
}

function bytesToIpv4Octets(bytes: Uint8Array, offset: number): [number, number, number, number] {
  return [bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!];
}

function extractEmbeddedIpv4FromV6Bytes(bytes: Uint8Array): [number, number, number, number] | null {
  let first10Zero = true;
  for (let i = 0; i < 10; i += 1) {
    if (bytes[i] !== 0) {
      first10Zero = false;
      break;
    }
  }
  // ::ffff:0:0/96 (IPv4-mapped)
  if (first10Zero && bytes[10] === 0xff && bytes[11] === 0xff) {
    return bytesToIpv4Octets(bytes, 12);
  }
  // ::/96 (IPv4-compatible，排除 :: 与 ::1)
  if (first10Zero && bytes[10] === 0 && bytes[11] === 0) {
    const tail = bytesToIpv4Octets(bytes, 12);
    const isZeroOrOne = tail[0] === 0 && tail[1] === 0 && tail[2] === 0 && (tail[3] === 0 || tail[3] === 1);
    if (!isZeroOrOne) {
      return tail;
    }
  }
  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes[4] === 0 &&
    bytes[5] === 0 &&
    bytes[6] === 0 &&
    bytes[7] === 0 &&
    bytes[8] === 0 &&
    bytes[9] === 0 &&
    bytes[10] === 0 &&
    bytes[11] === 0
  ) {
    return bytesToIpv4Octets(bytes, 12);
  }
  // 64:ff9b:1::/48 (NAT64 local-use)
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes[4] === 0x00 &&
    bytes[5] === 0x01
  ) {
    return bytesToIpv4Octets(bytes, 12);
  }
  // 2002::/16 (6to4)
  if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    return bytesToIpv4Octets(bytes, 2);
  }
  return null;
}

/**
 * 解析 IPv4-mapped / 内嵌 IPv6 地址（兼容 ::ffff:、::/96、NAT64 64:ff9b::/96、6to4 2002::/16）
 */
export function extractMappedIpv4(host: string): string | null {
  const bytes = parseIpv6Bytes(host);
  if (!bytes) return null;
  const embedded = extractEmbeddedIpv4FromV6Bytes(bytes);
  return embedded ? embedded.join(".") : null;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (isIP(ip) !== 4) return null;
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
}

function isIpv4MetadataOrLinkLocal(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  return a === 169 && b === 254;
}

function isIpv4PrivateOrLoopback(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  // RFC 2544 benchmark (198.18.0.0/15) & RFC 5737 documentation ranges
  if (a === 198 && (b === 18 || b === 19)) return true;
  const c = octets[2];
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

function isIpv6LinkLocal(host: string): boolean {
  const bytes = parseIpv6Bytes(host);
  if (!bytes) return false;
  // fe80::/10 => 1111 1110 10xx xxxx
  return bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80;
}

function isIpv6LoopbackBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < 15; i += 1) {
    if (bytes[i] !== 0) return false;
  }
  return bytes[15] === 1;
}

function isIpv6UnspecifiedBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < 16; i += 1) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

function isIpv6UniqueLocalOrSpecial(host: string): boolean {
  const bytes = parseIpv6Bytes(host);
  if (!bytes) return false;
  if (isIpv6LoopbackBytes(bytes) || isIpv6UnspecifiedBytes(bytes)) return true;
  // fc00::/7 (ULA)
  if ((bytes[0]! & 0xfe) === 0xfc) return true;
  // fe80::/10 (link-local) & fec0::/10 (deprecated site-local)
  if (bytes[0] === 0xfe && ((bytes[1]! & 0xc0) === 0x80 || (bytes[1]! & 0xc0) === 0xc0)) {
    return true;
  }
  // ff00::/8 (multicast)
  if (bytes[0] === 0xff) return true;
  return false;
}

/**
 * 判断主机名/IP 是否属于云元数据或链路本地地址（含 IPv4-mapped IPv6）
 */
export function isMetadataOrLinkLocalHost(hostname: string): boolean {
  const host = stripIpv6Brackets(hostname);
  if (
    host === "metadata.google.internal" ||
    host === "metadata" ||
    host === "metadata.azure.internal" ||
    host === "fd00:ec2::254"
  ) {
    return true;
  }
  const mappedV4 = extractMappedIpv4(host);
  const v4 = parseIpv4Octets(mappedV4 ?? host);
  if (v4) {
    return isIpv4MetadataOrLinkLocal(v4);
  }
  if (isIpv6LinkLocal(host)) {
    return true;
  }
  return false;
}

/**
 * 判断主机名/IP 是否属于环回地址（localhost / 127.0.0.0/8 / ::1 / ::ffff:127.x）
 */
export function isLoopbackHost(hostname: string): boolean {
  const host = stripIpv6Brackets(hostname);
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0:0:0:0:0:0:0:1") {
    return true;
  }
  const v6Bytes = parseIpv6Bytes(host);
  if (v6Bytes && isIpv6LoopbackBytes(v6Bytes)) {
    return true;
  }
  const mappedV4 = extractMappedIpv4(host);
  const v4 = parseIpv4Octets(mappedV4 ?? host);
  return v4 !== null && v4[0] === 127;
}

/**
 * 判断主机名/IP 是否属于私有网络、环回或保留地址（含 IPv4-mapped/兼容/NAT64/6to4/ULA/site-local/multicast 与 CGNAT）
 */
export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = stripIpv6Brackets(hostname);
  if (host === "localhost" || host.endsWith(".localhost")) {
    return true;
  }
  const mappedV4 = extractMappedIpv4(host);
  const v4 = parseIpv4Octets(mappedV4 ?? host);
  if (v4) {
    return isIpv4PrivateOrLoopback(v4);
  }
  if (isIpv6UniqueLocalOrSpecial(host) || isIpv6LinkLocal(host)) {
    return true;
  }
  return false;
}

/**
 * 对远程 URL 的主机名与 DNS 解析结果做 SSRF 校验
 * - 始终拒绝云元数据与链路本地地址
 * - 默认拒绝私有网络与环回地址（allowLoopback=true 仅放行环回地址用于显式本地回环场景）
 */
export interface SsrfValidationResult {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly resolvedAddress?: string;
  readonly resolvedFamily?: 4 | 6;
}

export async function validateRemoteHostForSsrf(
  hostname: string,
  options: { readonly allowLoopback?: boolean } = {},
): Promise<SsrfValidationResult> {
  const host = stripIpv6Brackets(hostname);
  if (!host) {
    return { allowed: false, reason: "Empty hostname" };
  }
  if (isMetadataOrLinkLocalHost(host)) {
    return { allowed: false, reason: `Metadata or link-local host '${host}' is blocked` };
  }
  if (isLoopbackHost(host)) {
    if (!options.allowLoopback) {
      return { allowed: false, reason: `Loopback host '${host}' is blocked` };
    }
    const ipVer = isIP(host);
    if (ipVer === 4 || ipVer === 6) {
      return { allowed: true, resolvedAddress: host, resolvedFamily: ipVer };
    }
    try {
      const records = await dns.lookup(host, { all: true, verbatim: true });
      const safeLoopback = records.find((rec) => isLoopbackHost(rec.address));
      if (safeLoopback && (safeLoopback.family === 4 || safeLoopback.family === 6)) {
        return {
          allowed: true,
          resolvedAddress: safeLoopback.address,
          resolvedFamily: safeLoopback.family,
        };
      }
    } catch {
      // localhost 在极端隔离环境下回退至 IPv4 环回地址
    }
    return { allowed: true, resolvedAddress: "127.0.0.1", resolvedFamily: 4 };
  }
  if (isPrivateOrLoopbackHost(host)) {
    return { allowed: false, reason: `Private network host '${host}' is blocked` };
  }

  // 若本身已是公网 IP 字面量，无需 DNS 查询
  const literalFamily = isIP(host);
  if (literalFamily === 4 || literalFamily === 6) {
    return { allowed: true, resolvedAddress: host, resolvedFamily: literalFamily };
  }

  // 解析 DNS A/AAAA 记录，防止 DNS 重绑定指向内网或云元数据地址（fail-closed）
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch (err) {
    return {
      allowed: false,
      reason: `DNS lookup failed for host '${host}': ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (records.length === 0) {
    return { allowed: false, reason: `DNS lookup returned no records for host '${host}'` };
  }

  for (const rec of records) {
    if (isMetadataOrLinkLocalHost(rec.address)) {
      return {
        allowed: false,
        reason: `Host '${host}' resolved to blocked metadata/link-local IP '${rec.address}'`,
      };
    }
    if (isLoopbackHost(rec.address)) {
      if (!options.allowLoopback) {
        return {
          allowed: false,
          reason: `Host '${host}' resolved to blocked loopback IP '${rec.address}'`,
        };
      }
      continue;
    }
    if (isPrivateOrLoopbackHost(rec.address)) {
      return {
        allowed: false,
        reason: `Host '${host}' resolved to blocked private IP '${rec.address}'`,
      };
    }
  }

  const first = records[0];
  const family: 4 | 6 = first.family === 6 ? 6 : 4;
  return { allowed: true, resolvedAddress: first.address, resolvedFamily: family };
}

export class PinnedResponseSizeError extends Error {
  public readonly maxBytes: number;
  constructor(maxBytes: number) {
    super(`Response body exceeded maximum allowed size (${maxBytes} bytes)`);
    this.name = "PinnedResponseSizeError";
    this.maxBytes = maxBytes;
  }
}

export interface PinnedHttpRequestOptions {
  readonly url: URL;
  readonly resolvedAddress: string;
  readonly resolvedFamily: 4 | 6;
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}

export interface PinnedHttpResponse {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: Uint8Array;
}

/**
 * 使用已校验的 IP/地址族钉扎底层 TCP 连接，消除 DNS 校验与实际连接之间的 DNS Rebinding TOCTOU 窗口。
 * 底层基于 node:http / node:https，天然不自动跟随重定向，且为 HTTPS 保留原始 hostname 作为 TLS SNI。
 */
export async function pinnedHttpRequest(
  options: PinnedHttpRequestOptions,
): Promise<PinnedHttpResponse> {
  const isHttps = options.url.protocol === "https:";
  const cleanHost = stripIpv6Brackets(options.url.hostname);
  const pinnedLookup = (
    _hostname: string,
    lookupOpts: unknown,
    callback: (...args: unknown[]) => void,
  ): void => {
    const wantsAll =
      typeof lookupOpts === "object" &&
      lookupOpts !== null &&
      "all" in lookupOpts &&
      Boolean((lookupOpts as { all?: boolean }).all);
    if (wantsAll) {
      callback(null, [{ address: options.resolvedAddress, family: options.resolvedFamily }]);
      return;
    }
    callback(null, options.resolvedAddress, options.resolvedFamily);
  };

  return new Promise<PinnedHttpResponse>((resolve, reject) => {
    let settled = false;
    const finishReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const finishResolve = (res: PinnedHttpResponse): void => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const reqOptions: http.RequestOptions & { servername?: string } = {
      protocol: options.url.protocol,
      hostname: options.url.hostname,
      port: options.url.port || (isHttps ? 443 : 80),
      path: `${options.url.pathname}${options.url.search}`,
      method: options.method ?? "GET",
      headers: {
        host: options.url.host,
        ...(options.headers ?? {}),
      },
      lookup: pinnedLookup as unknown as http.RequestOptions["lookup"],
      ...(options.signal ? { signal: options.signal } : {}),
      ...(isHttps && isIP(cleanHost) === 0 ? { servername: cleanHost } : {}),
    };

    const transport = isHttps ? https : http;
    const req = transport.request(reqOptions, (res) => {
      const declared = Number(res.headers["content-length"] ?? 0);
      if (Number.isFinite(declared) && declared > options.maxBytes) {
        res.destroy();
        finishReject(new PinnedResponseSizeError(options.maxBytes));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (chunk: Buffer | string) => {
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        total += buf.byteLength;
        if (total > options.maxBytes) {
          res.destroy();
          finishReject(new PinnedResponseSizeError(options.maxBytes));
          return;
        }
        chunks.push(buf);
      });
      res.on("error", (err) => finishReject(err));
      res.on("end", () => {
        const merged = Buffer.concat(chunks, total);
        finishResolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength),
        });
      });
    });

    req.on("error", (err) => finishReject(err));
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

/**
 * 流式读取 Fetch Response 文本并强制字节上限，防止上游/本地异常服务返回超大响应体耗尽内存
 */
export async function readResponseTextBounded(
  res: Response,
  maxBytes: number,
): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new PinnedResponseSizeError(maxBytes);
  }
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new PinnedResponseSizeError(maxBytes);
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new PinnedResponseSizeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)), total).toString("utf8");
}
