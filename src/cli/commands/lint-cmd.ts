import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  runRedoclyLint,
  type LintEngineKind,
} from "../../verification/index.js";
import { parseEnumFlag, parseFlags, parseIntFlag } from "./arg-utils.js";

export const lintCommand: CommandDefinition<Record<string, unknown>> = {
  name: "lint",
  description:
    "Validate OpenAPI specifications via @redocly/cli with deterministic offline builtin fallback",
  implemented: true,
  mutatingOrIo: false,
  wave: "Wave 3 (C17)",
  handler: async (ctx: CommandContext) => {
    const f = parseFlags(
      ctx.argv,
      {
        value: ["--input", "--engine", "--timeout-ms"],
        bool: ["--strict"],
      },
      "lint",
    );
    const input = f.values.get("--input");
    if (!input) {
      throw new WireError("INVALID_ARGUMENT", "Missing required --input <openapi>");
    }
    const engine = parseEnumFlag<LintEngineKind>(
      f.values.get("--engine"),
      "--engine",
      ["auto", "redocly", "builtin"],
      "auto",
    );
    const timeoutMs = parseIntFlag(f.values.get("--timeout-ms"), "--timeout-ms");
    const safeInput = ctx.assertPathWithinWorkdir(input);
    const workdir = ctx.workdir ?? process.cwd();

    const result = await runRedoclyLint({
      inputPath: safeInput,
      workdir,
      engine,
      strict: f.bools.has("--strict"),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });

    const payload: Record<string, unknown> = {
      input: safeInput,
      engine: result.engine,
      ...(result.degraded ? { degraded: result.degraded } : {}),
      valid: result.valid,
      endpointCount: result.endpointCount,
      errors: result.errors,
      warnings: result.warnings,
    };

    return {
      data: payload,
      textRenderer: (d) =>
        `OpenAPI lint (${String(d.engine)}${d.degraded ? ` / ${String(d.degraded)}` : ""}): valid=${String(d.valid)}, endpoints=${String(d.endpointCount)}, errors=${(d.errors as string[]).length}, warnings=${(d.warnings as string[]).length}`,
      ndjsonRenderer: (d): readonly NdjsonRecord[] => [{ type: "summary", payload: d }],
    };
  },
};

export function registerLintCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(lintCommand);
}
