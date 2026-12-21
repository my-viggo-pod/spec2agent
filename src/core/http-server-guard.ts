import { createHash, timingSafeEqual } from "node:crypto";
import { WireError } from "./exit-codes.js";
import { isLoopbackHost } from "./network-guard.js";

export const DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE = 120;
const MAX_TRACKED_IPS = 1024;

/**
 * 定长 SHA-256 常量时间 Bearer Token 校验（消除长度时序侧信道，供 MCP / Dify KB 等本地 HTTP 服务复用）
 */
export function verifyBearerToken(
  authHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!authHeader || !expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match?.[1]) return false;
  const providedDigest = createHash("sha256").update(match[1], "utf8").digest();
  const expectedDigest = createHash("sha256").update(expectedToken, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * 从 Host / Origin 头提取主机名
 */
export function extractHostnameFromHeader(headerVal: string): string | null {
  try {
    const parsed = new URL(headerVal.includes("://") ? headerVal : `http://${headerVal}`);
    return parsed.hostname;
  } catch {
    return null;
  }
}

/**
 * 校验 Host / Origin 头是否属于本地环回地址（防 DNS Rebinding）
 */
export function isAllowedLoopbackHeader(headerVal: string | undefined): boolean {
  if (!headerVal) return true;
  const hostname = extractHostnameFromHeader(headerVal.trim());
  return hostname !== null && isLoopbackHost(hostname);
}

/**
 * 校验 HTTP 服务绑定地址：默认仅允许环回地址，非环回需显式开启 allowNonLoopback
 */
export function assertSafeBindHost(
  rawHost: string,
  allowNonLoopback: boolean,
  serviceLabel: string,
): string {
  const host = rawHost.trim();
  if (!host || host.includes("\0")) {
    throw new WireError("INVALID_ARGUMENT", `${serviceLabel} bind host must be a non-empty valid hostname or IP`);
  }
  if (!allowNonLoopback && !isLoopbackHost(host)) {
    throw new WireError(
      "PERMISSION_DENIED",
      `${serviceLabel} refuses non-loopback bind host '${host}' over plaintext HTTP without explicit --allow-non-loopback`,
      { hint: "Bind to 127.0.0.1 / ::1 (recommended) or pass --allow-non-loopback behind a TLS reverse proxy" },
    );
  }
  return host;
}

export interface IpRateLimiter {
  allow(clientIp: string, nowMs?: number): boolean;
}

/**
 * 轻量按 IP 限流器（固定 1 分钟窗口 + 上限驱逐，零外部依赖）
 */
export function createIpRateLimiter(
  limitPerMinute: number = DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE,
  windowMs: number = 60_000,
): IpRateLimiter {
  const windows = new Map<string, { count: number; resetAt: number }>();

  return {
    allow(clientIp: string, nowMs: number = Date.now()): boolean {
      if (windows.size >= MAX_TRACKED_IPS && !windows.has(clientIp)) {
        for (const [key, entry] of windows) {
          if (nowMs >= entry.resetAt) {
            windows.delete(key);
          }
        }
        if (windows.size >= MAX_TRACKED_IPS) {
          const oldestKey = windows.keys().next().value;
          if (oldestKey !== undefined) {
            windows.delete(oldestKey);
          }
        }
      }
      const existing = windows.get(clientIp);
      if (!existing || nowMs >= existing.resetAt) {
        windows.set(clientIp, { count: 1, resetAt: nowMs + windowMs });
        return true;
      }
      if (existing.count >= limitPerMinute) {
        return false;
      }
      existing.count += 1;
      return true;
    },
  };
}
