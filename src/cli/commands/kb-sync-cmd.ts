import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  createRagEngineDriver,
  type RagDriverKind,
} from "../../knowledge/driver/driver-factory.js";
import type { SyncResult } from "../../knowledge/types.js";

interface KbSyncCliArgs {
  readonly domain: string;
  readonly targetDir: string;
  readonly sinceCursor?: string;
  readonly driver: RagDriverKind;
  readonly dbPath?: string;
}

function readFlagValue(
  argv: readonly string[],
  index: number,
  flag: string,
): { value: string; nextIndex: number } {
  const token = argv[index]!;
  const eqIdx = token.indexOf("=");
  if (eqIdx > 0) {
    return { value: token.slice(eqIdx + 1), nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) {
    throw new WireError("INVALID_ARGUMENT", `Flag '${flag}' requires a value`);
  }
  return { value: next, nextIndex: index + 1 };
}

function parseKbSyncArgs(argv: readonly string[]): KbSyncCliArgs {
  let domain = "api";
  let targetDir: string | undefined;
  let sinceCursor: string | undefined;
  let driver: RagDriverKind = "auto";
  let dbPath: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--domain" || token.startsWith("--domain=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--domain");
      domain = value;
      i = nextIndex;
      continue;
    }
    if (token === "--target" || token.startsWith("--target=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--target");
      targetDir = value;
      i = nextIndex;
      continue;
    }
    if (token === "--since" || token.startsWith("--since=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--since");
      sinceCursor = value;
      i = nextIndex;
      continue;
    }
    if (token === "--driver" || token.startsWith("--driver=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--driver");
      if (value !== "auto" && value !== "weknora-lite" && value !== "local-sqlite") {
        throw new WireError("INVALID_ARGUMENT", `Unknown --driver '${value}'`);
      }
      driver = value;
      i = nextIndex;
      continue;
    }
    if (token === "--db" || token.startsWith("--db=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--db");
      dbPath = value;
      i = nextIndex;
      continue;
    }
    throw new WireError("INVALID_ARGUMENT", `Unknown flag '${token}' for kb sync`);
  }

  if (!targetDir || targetDir.trim().length === 0) {
    throw new WireError("INVALID_ARGUMENT", "Missing required --target <dir>");
  }

  return {
    domain,
    targetDir,
    ...(sinceCursor !== undefined ? { sinceCursor } : {}),
    driver,
    ...(dbPath !== undefined ? { dbPath } : {}),
  };
}

function buildPayload(res: SyncResult): Record<string, unknown> {
  return {
    domain: res.domain,
    targetDir: res.targetDir,
    added: res.added,
    updated: res.updated,
    invalidated: res.invalidated,
    cursor: res.cursor,
    degraded: res.degraded,
  };
}

export const kbSyncCommand: CommandDefinition<Record<string, unknown>> = {
  name: "kb sync",
  description: "Synchronize domain knowledge base increments to a local directory",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 1 (C06)",
  handler: async (ctx: CommandContext) => {
    const parsed = parseKbSyncArgs(ctx.argv);
    const workdir = ctx.workdir ?? process.cwd();
    const safeTarget = ctx.assertPathWithinWorkdir(parsed.targetDir);
    const safeDbPath =
      parsed.dbPath !== undefined
        ? ctx.assertPathWithinWorkdir(parsed.dbPath)
        : undefined;

    const driver = createRagEngineDriver({
      driver: parsed.driver,
      workdir,
      ...(safeDbPath !== undefined ? { dbPath: safeDbPath } : {}),
    });

    try {
      const res = await driver.sync(parsed.domain, safeTarget, parsed.sinceCursor);
      const payload = buildPayload(res);
      return {
        data: payload,
        textRenderer: (d) =>
          `Synced domain=${String(d.domain)} -> ${String(d.targetDir)} (added=${String(d.added)}, updated=${String(d.updated)}, invalidated=${String(d.invalidated)}, cursor=${String(d.cursor)}, degraded=${String(d.degraded)})`,
        ndjsonRenderer: (d): readonly NdjsonRecord[] => [
          { type: "summary", payload: d },
        ],
      };
    } finally {
      await driver.close?.();
    }
  },
};

export function registerKbSyncCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(kbSyncCommand);
}
