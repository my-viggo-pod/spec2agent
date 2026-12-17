import dns from "node:dns/promises";
import { isIP } from "node:net";

/**
 * 去除 IPv6 主机名方括号并转小写
 */
export function stripIpv6Brackets(host: string): string {
  const lowered = host.trim().toLowerCase();
  return lowered.startsWith("[") && lowered.endsWith("]")
    ? lowered.slice(1, -1)
    : lowered;
}

/**
 * 解析 IPv4-mapped IPv6 地址（兼容点分 ::ffff:169.254.169.254 与 WHATWG URL 规范化的十六进制 ::ffff:a9fe:a9fe）
 */
export function extractMappedIpv4(host: string): string | null {
  const normalized = stripIpv6Brackets(host);
  if (!normalized.startsWith("::ffff:")) return null;
  const suffix = normalized.slice("::ffff:".length);
  if (isIP(suffix) === 4) {
    return suffix;
  }
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(suffix);
  if (!hexMatch) return null;
  const hi = Number.parseInt(hexMatch[1]!, 16);
  const lo = Number.parseInt(hexMatch[2]!, 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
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
  return false;
}

function isIpv6LinkLocal(host: string): boolean {
  // fe80::/10 => fe8x, fe9x, feax, febx
  return /^fe[89ab][0-9a-f]:/i.test(host) || host === "fe80::";
}

function isIpv6UniqueLocalOrLoopback(host: string): boolean {
  if (host === "::1" || host === "::" || host === "0:0:0:0:0:0:0:1" || host === "0:0:0:0:0:0:0:0") {
    return true;
  }
  // fc00::/7 => fcXX / fdXX
  return /^f[cd][0-9a-f]{2}:/i.test(host);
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
  const mappedV4 = extractMappedIpv4(host);
  const v4 = parseIpv4Octets(mappedV4 ?? host);
  return v4 !== null && v4[0] === 127;
}

/**
 * 判断主机名/IP 是否属于私有网络、环回或保留地址（含 IPv4-mapped IPv6 与 CGNAT）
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
  if (isIpv6UniqueLocalOrLoopback(host) || isIpv6LinkLocal(host)) {
    return true;
  }
  return false;
}

/**
 * 对远程 URL 的主机名与 DNS 解析结果做 SSRF 校验
 * - 始终拒绝云元数据与链路本地地址
 * - 默认拒绝私有网络与环回地址（allowLoopback=true 仅放行环回地址用于显式本地回环场景）
 */
export async function validateRemoteHostForSsrf(
  hostname: string,
  options: { readonly allowLoopback?: boolean } = {},
): Promise<{ readonly allowed: boolean; readonly reason?: string }> {
  const host = stripIpv6Brackets(hostname);
  if (!host) {
    return { allowed: false, reason: "Empty hostname" };
  }
  if (isMetadataOrLinkLocalHost(host)) {
    return { allowed: false, reason: `Metadata or link-local host '${host}' is blocked` };
  }
  if (isLoopbackHost(host)) {
    if (options.allowLoopback) {
      return { allowed: true };
    }
    return { allowed: false, reason: `Loopback host '${host}' is blocked` };
  }
  if (isPrivateOrLoopbackHost(host)) {
    return { allowed: false, reason: `Private network host '${host}' is blocked` };
  }

  // 若本身已是公网 IP 字面量，无需 DNS 查询
  if (isIP(host) !== 0) {
    return { allowed: true };
  }

  // 解析 DNS A/AAAA 记录，防止 DNS 重绑定指向内网或云元数据地址
  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    // DNS 解析失败交由后续 fetch 报网络错误
    return { allowed: true };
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

  return { allowed: true };
}
