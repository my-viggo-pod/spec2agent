import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RagEngineDriver } from "../types.js";
import { LocalSqliteFtsDriver } from "./local-sqlite-fts-driver.js";
import { WeKnoraLiteDriver } from "./weknora-lite-driver.js";

export type RagDriverKind = "auto" | "weknora-lite" | "local-sqlite";

function resolveDefaultWeKnoraLiteBinary(): string | undefined {
  const fromEnv = process.env.APIFORGE_WEKNORA_LITE_BIN?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) {
    return fromEnv;
  }
  const currentFile = fileURLToPath(import.meta.url);
  const repoRoot = path.resolve(path.dirname(currentFile), "../../..");
  const candidate = path.join(repoRoot, ".tools/bin/WeKnora-lite");
  if (fs.existsSync(candidate)) {
    return candidate;
  }
  return undefined;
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
  const kind = options.driver ?? "auto";
  const resolvedDbPath =
    options.dbPath ?? path.join(options.workdir, ".api-forge/kb/apiforge-kb.sqlite");

  if (kind === "local-sqlite") {
    return new LocalSqliteFtsDriver(resolvedDbPath, options.workdir);
  }

  const envUrl = options.weknoraUrl ?? process.env.APIFORGE_WEKNORA_LITE_URL?.trim();
  const binPath = resolveDefaultWeKnoraLiteBinary();

  if (kind === "weknora-lite" || envUrl) {
    return new WeKnoraLiteDriver({
      workdir: options.workdir,
      ...(envUrl ? { baseUrl: envUrl } : {}),
      ...(binPath ? { binaryPath: binPath } : {}),
    });
  }

  if (binPath && process.env.APIFORGE_PREFER_WEKNORA_LITE === "1") {
    return new WeKnoraLiteDriver({
      workdir: options.workdir,
      binaryPath: binPath,
    });
  }

  return new LocalSqliteFtsDriver(resolvedDbPath, options.workdir);
}
