import { runWithStage, type NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import type { RagDriverKind } from "../../knowledge/driver/driver-factory.js";
import type { SyncResult } from "../../knowledge/types.js";
import { parseDriverKind, parseFlags } from "./arg-utils.js";
import { withKnowledgeRuntime } from "./knowledge-factory.js";

interface KbSyncCliArgs {
  readonly domain: string;
  readonly targetDir: string;
  readonly sinceCursor?: string;
  readonly driver: RagDriverKind;
  readonly dbPath?: string;
}

function parseKbSyncArgs(argv: readonly string[]): KbSyncCliArgs {
  const f = parseFlags(
    argv,
    {
      value: ["--domain", "--target", "--since", "--driver", "--db"],
    },
    "kb sync",
  );
  const domain = f.values.get("--domain") ?? "api";
  const targetDir = f.values.get("--target");
  const sinceCursor = f.values.get("--since");
  const driver = parseDriverKind(f.values.get("--driver"));
  const dbPath = f.values.get("--db");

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
    const safeTarget = ctx.assertPathWithinWorkdir(parsed.targetDir);

    ctx.emitStage?.({
      stage: "runtime",
      status: "started",
      detail: { driver: parsed.driver },
    });
    const runtimeStartMs = Date.now();
    return withKnowledgeRuntime(
      ctx,
      {
        driver: parsed.driver,
        ...(parsed.dbPath !== undefined ? { dbPath: parsed.dbPath } : {}),
      },
      async ({ driver }) => {
        ctx.emitStage?.({
          stage: "runtime",
          status: "completed",
          duration_ms: Math.max(0, Date.now() - runtimeStartMs),
          detail: { driver: parsed.driver },
        });
        const res = await runWithStage(
          ctx.emitStage,
          "sync",
          () => driver.sync(parsed.domain, safeTarget, parsed.sinceCursor),
          { domain: parsed.domain },
          (r) => ({
            domain: r.domain,
            added: r.added,
            updated: r.updated,
            invalidated: r.invalidated,
            degraded: r.degraded,
          }),
        );
        const payload = buildPayload(res);
        return {
          data: payload,
          textRenderer: (d) =>
            `Synced domain=${String(d.domain)} -> ${String(d.targetDir)} (added=${String(d.added)}, updated=${String(d.updated)}, invalidated=${String(d.invalidated)}, cursor=${String(d.cursor)}, degraded=${String(d.degraded)})`,
          ndjsonRenderer: (d): readonly NdjsonRecord[] => [{ type: "summary", payload: d }],
        };
      },
    );
  },
};

export function registerKbSyncCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(kbSyncCommand);
}
