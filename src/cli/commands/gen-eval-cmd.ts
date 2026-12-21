import { runWithStage, type NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import { isMetadataOrLinkLocalHost } from "../../core/network-guard.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  DEFAULT_GATE_SMOKE_RETRIES,
  DEFAULT_PREVIEW_BASE_URL,
  DefaultMockGenStrategy,
  generatePytestSuite,
  loadApiSpecFile,
  runSchemathesisEval,
  runSmokeLoop,
  type EvalEngineKind,
  type EvalTarget,
  type GateMode,
  type SmokeReport,
} from "../../verification/index.js";
import { parseEnumFlag, parseFlags, parseIntFlag } from "./arg-utils.js";

export const genEvalCommand: CommandDefinition<Record<string, unknown>> = {
  name: "gen-eval",
  description:
    "Generate Python pytest contract suites or delegate property-based testing to Schemathesis",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 3 (C17)",
  handler: async (ctx: CommandContext) => {
    const f = parseFlags(
      ctx.argv,
      {
        value: [
          "--input",
          "--output",
          "--target",
          "--base-url",
          "--gate-mode",
          "--max-retries",
          "--timeout-ms",
          "--engine",
        ],
        bool: ["--run-smoke"],
      },
      "gen-eval",
    );
    const input = f.values.get("--input");
    if (!input) throw new WireError("INVALID_ARGUMENT", "Missing required --input <openapi>");
    const output = f.values.get("--output");
    if (!output) throw new WireError("INVALID_ARGUMENT", "Missing required --output <dir>");

    const engine = parseEnumFlag<EvalEngineKind>(
      f.values.get("--engine"),
      "--engine",
      ["pytest", "schemathesis"],
      "pytest",
    );

    const targetRaw = f.values.get("--target") ?? "mock";
    if (targetRaw !== "mock" && targetRaw !== "live") {
      throw new WireError("INVALID_ARGUMENT", `Invalid --target '${targetRaw}'. Expected mock or live`);
    }
    const target: EvalTarget = targetRaw;

    const baseUrl = f.values.get("--base-url");
    if (target === "live") {
      if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
        throw new WireError(
          "INVALID_ARGUMENT",
          "--target live requires an explicit http(s) --base-url <url>",
        );
      }
      let parsedBase: URL;
      try {
        parsedBase = new URL(baseUrl);
      } catch {
        throw new WireError("INVALID_ARGUMENT", `Invalid --base-url '${baseUrl}'`);
      }
      if (isMetadataOrLinkLocalHost(parsedBase.hostname)) {
        throw new WireError(
          "PERMISSION_DENIED",
          `Cloud metadata or link-local --base-url '${baseUrl}' is forbidden`,
        );
      }
    }

    const gateRaw = f.values.get("--gate-mode") ?? "off";
    if (gateRaw !== "off" && gateRaw !== "smoke") {
      throw new WireError("INVALID_ARGUMENT", `Invalid --gate-mode '${gateRaw}'. Expected off or smoke`);
    }
    const gateMode: GateMode = gateRaw;
    const maxRetries = parseIntFlag(f.values.get("--max-retries"), "--max-retries") ?? DEFAULT_GATE_SMOKE_RETRIES;
    const timeoutMs = parseIntFlag(f.values.get("--timeout-ms"), "--timeout-ms");

    const workdir = ctx.workdir ?? process.cwd();
    const safeInput = ctx.assertPathWithinWorkdir(input);
    const safeOutput = ctx.assertPathWithinWorkdir(output);

    if (engine === "schemathesis") {
      const targetUrl = baseUrl ?? DEFAULT_PREVIEW_BASE_URL;
      const stRes = await runSchemathesisEval({
        inputPath: safeInput,
        baseUrl: targetUrl,
        workdir,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      const payload: Record<string, unknown> = {
        engine: "schemathesis",
        input: safeInput,
        baseUrl: stRes.baseUrl,
        passed: stRes.passed,
        exitCode: stRes.exitCode,
        durationMs: stRes.durationMs,
      };
      return {
        data: payload,
        textRenderer: (d) =>
          `Schemathesis eval (${String(d.baseUrl)}): passed=${String(d.passed)}, exitCode=${String(d.exitCode)}`,
        ndjsonRenderer: (d): readonly NdjsonRecord[] => [{ type: "summary", payload: d }],
      };
    }

    const spec = await runWithStage(ctx.emitStage, "load_spec", () => loadApiSpecFile(safeInput));
    const bundle = await runWithStage(
      ctx.emitStage,
      "mock_gen",
      () => new DefaultMockGenStrategy().generate(spec),
      undefined,
      (b) => ({ endpointCount: b.endpointCount }),
    );
    const generated = await runWithStage(
      ctx.emitStage,
      "generate",
      () =>
        generatePytestSuite(bundle, {
          outputDir: safeOutput,
          target,
          ...(baseUrl ? { baseUrl } : {}),
        }),
      { target },
      (g) => ({ files: g.files.length, testCaseCount: g.testCaseCount }),
    );

    let smoke: SmokeReport | undefined;
    if (f.bools.has("--run-smoke")) {
      smoke = await runSmokeLoop({
        bundle,
        suiteDir: safeOutput,
        workdir,
        target,
        ...(baseUrl ? { baseUrl } : {}),
        gateMode,
        maxRetries,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(ctx.emitStage !== undefined ? { onStage: ctx.emitStage } : {}),
      });
    }

    const payload: Record<string, unknown> = {
      engine: "pytest",
      outputDir: generated.outputDir,
      target: generated.target,
      ...(generated.baseUrl ? { baseUrl: generated.baseUrl } : {}),
      files: generated.files,
      endpointCount: generated.endpointCount,
      testCaseCount: generated.testCaseCount,
      gateMode,
      ...(smoke ? { smoke } : {}),
    };

    return {
      data: payload,
      textRenderer: (d) =>
        `Generated pytest suite (${String(d.target)}) in ${String(d.outputDir)}: files=${(d.files as string[]).length}, cases=${String(d.testCaseCount)}` +
        (smoke ? `, smoke=${smoke.passed ? "PASS" : "FAIL"} (${smoke.attempts.length} attempt(s))` : ""),
      ndjsonRenderer: (d): readonly NdjsonRecord[] => [
        { type: "progress", payload: { stage: "generate", files: d.files, testCaseCount: d.testCaseCount } },
        ...(smoke ? [{ type: "progress" as const, payload: { stage: "smoke", passed: smoke.passed, attempts: smoke.attempts.length } }] : []),
        { type: "summary", payload: { outputDir: d.outputDir, target: d.target, testCaseCount: d.testCaseCount, ...(smoke ? { passed: smoke.passed } : {}) } },
      ],
    };
  },
};

export function registerGenEvalCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(genEvalCommand);
}
