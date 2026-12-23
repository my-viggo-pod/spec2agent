import fs from "node:fs";
import path from "node:path";
import { resolvePackageRoot } from "../../core/package-root.js";
import { resolveExecutableName } from "../../runtime/platform.js";
import type { RagEngineDriver } from "../types.js";
import { LocalSqliteFtsDriver } from "./local-sqlite-fts-driver.js";
import { WeKnoraLiteDriver } from "./weknora-lite-driver.js";

export type RagDriverKind = "auto" | "weknora-lite" | "local-sqlite";

export const WEKNORA_LITE_RECOMMENDED_VERSION = "0.9.1";

export interface RagDriverResolution {
  readonly driver: RagEngineDriver;
  readonly kind: "weknora-lite" | "local-sqlite";
  readonly fallbackReason?: string;
  readonly upstreamVersion?: string;
}

function resolveDefaultWeKnoraLiteBinary(): string | undefined {
  const fromEnv = process.env.SPEC2AGENT_WEKNORA_LITE_BIN?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) {
    return fromEnv;
  }
  const candidate = path.join(resolvePackageRoot(), ".tools", "bin", resolveExecutableName("WeKnora-lite"));
  if (fs.existsSync(candidate)) {
    return candidate;
  }
  return undefined;
}

/**
 * 解析并返回 RagEngineDriver 与诊断元数据：
 * 优先委托官方 WeKnora-lite v0.9.1（已配置 URL 或本地已编译二进制且启用优先标志），
 * 未安装或不可达时确定性回退零外部依赖的 LocalSqliteFtsDriver。
 */
export function resolveRagEngineDriver(options: {
  readonly driver?: RagDriverKind;
  readonly workdir: string;
  readonly dbPath?: string;
  readonly weknoraUrl?: string;
}): RagDriverResolution {
  const kind = options.driver ?? "auto";
  const resolvedDbPath =
    options.dbPath ?? path.join(options.workdir, ".spec2agent/kb/spec2agent-kb.sqlite");

  if (kind === "local-sqlite") {
    return {
      driver: new LocalSqliteFtsDriver(resolvedDbPath, options.workdir),
      kind: "local-sqlite",
    };
  }

  const envUrl = options.weknoraUrl ?? process.env.SPEC2AGENT_WEKNORA_LITE_URL?.trim();
  const binPath = resolveDefaultWeKnoraLiteBinary();

  if (kind === "weknora-lite" || envUrl) {
    return {
      driver: new WeKnoraLiteDriver({
        workdir: options.workdir,
        ...(envUrl ? { baseUrl: envUrl } : {}),
        ...(binPath ? { binaryPath: binPath } : {}),
      }),
      kind: "weknora-lite",
      upstreamVersion: WEKNORA_LITE_RECOMMENDED_VERSION,
    };
  }

  if (process.env.SPEC2AGENT_PREFER_WEKNORA_LITE === "1") {
    if (binPath) {
      return {
        driver: new WeKnoraLiteDriver({
          workdir: options.workdir,
          binaryPath: binPath,
        }),
        kind: "weknora-lite",
        upstreamVersion: WEKNORA_LITE_RECOMMENDED_VERSION,
      };
    }
    return {
      driver: new LocalSqliteFtsDriver(resolvedDbPath, options.workdir),
      kind: "local-sqlite",
      fallbackReason:
        "weknora-lite binary or URL unavailable (SPEC2AGENT_PREFER_WEKNORA_LITE=1); fell back to local-sqlite",
    };
  }

  return {
    driver: new LocalSqliteFtsDriver(resolvedDbPath, options.workdir),
    kind: "local-sqlite",
  };
}

/**
 * 构建默认 RagEngineDriver：优先连接显式配置或已编译的 WeKnora-lite，否则无缝回退内置 SQLite FTS5 驱动
 */
export function createRagEngineDriver(options: {
  readonly driver?: RagDriverKind;
  readonly workdir: string;
  readonly dbPath?: string;
  readonly weknoraUrl?: string;
}): RagEngineDriver {
  return resolveRagEngineDriver(options).driver;
}
