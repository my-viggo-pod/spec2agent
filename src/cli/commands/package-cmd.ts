import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import { runPackagePipeline } from "../../assets/packager/package-pipeline.js";
import type { PackageResult } from "../../assets/packager/types.js";
import { parseFlags } from "./arg-utils.js";

interface PackageCliArgs {
  readonly inputPath: string;
  readonly outputDir: string;
  readonly emitSkill: boolean;
  readonly emitMcp: boolean;
  readonly slug?: string;
  readonly baseUrl?: string;
}

function parsePackageArgs(argv: readonly string[]): PackageCliArgs {
  const f = parseFlags(
    argv,
    {
      value: ["--input", "--output", "--name", "--base-url"],
      bool: ["--skill", "--mcp"],
      aliases: { "-i": "--input", "-o": "--output" },
      hint: "Usage: api-forge package --input <openapi.json> [--name <slug>] [--base-url <url>] [--skill] [--mcp] [--output <dir>]",
    },
    "package",
  );

  const inputPath = f.values.get("--input");
  if (!inputPath || inputPath.trim().length === 0) {
    throw new WireError("INVALID_ARGUMENT", "Missing required --input <openapi.json>");
  }

  const outputDir = f.values.get("--output") ?? "./assets";
  const slug = f.values.get("--name");
  const baseUrl = f.values.get("--base-url");
  const skillFlag = f.bools.has("--skill");
  const mcpFlag = f.bools.has("--mcp");
  const emitAll = !skillFlag && !mcpFlag;

  return {
    inputPath,
    outputDir,
    emitSkill: emitAll || skillFlag,
    emitMcp: emitAll || mcpFlag,
    ...(slug !== undefined ? { slug } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
  };
}

function buildPayload(res: PackageResult): Record<string, unknown> {
  return {
    inputPath: res.inputPath,
    outputDir: res.outputDir,
    slug: res.slug,
    strategyId: res.strategyId,
    toolCount: res.toolCount,
    tools: res.tools,
    artifacts: res.artifacts,
  };
}

function renderNdjson(data: Record<string, unknown>): readonly NdjsonRecord[] {
  const tools = (data.tools ?? []) as PackageResult["tools"];
  const artifacts = (data.artifacts ?? []) as PackageResult["artifacts"];
  const records: NdjsonRecord[] = [
    {
      type: "progress",
      payload: {
        stage: "extract-tools",
        slug: data.slug,
        toolCount: data.toolCount,
      },
    },
  ];
  for (const tool of tools) {
    records.push({
      type: "item",
      payload: { kind: "tool", name: tool.name, method: tool.method, path: tool.path },
    });
  }
  records.push({
    type: "summary",
    payload: {
      slug: data.slug,
      strategyId: data.strategyId,
      toolCount: data.toolCount,
      artifacts,
    },
  });
  return records;
}

export const packageCommand: CommandDefinition<Record<string, unknown>> = {
  name: "package",
  description: "Generate Anthropic SKILL.md, mcp-server.json, and skills-batch.json from OpenAPI",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 1 (C07)",
  handler: async (ctx: CommandContext) => {
    const parsed = parsePackageArgs(ctx.argv);
    const workdir = ctx.workdir ?? process.cwd();
    const safeInput = ctx.assertPathWithinWorkdir(parsed.inputPath);
    const safeOutput = ctx.assertPathWithinWorkdir(parsed.outputDir);

    const res = await runPackagePipeline({
      inputPath: safeInput,
      workdir,
      outputDir: safeOutput,
      emitSkill: parsed.emitSkill,
      emitMcp: parsed.emitMcp,
      ...(parsed.slug !== undefined ? { slug: parsed.slug } : {}),
      ...(parsed.baseUrl !== undefined ? { baseUrl: parsed.baseUrl } : {}),
    });

    const payload = buildPayload(res);
    return {
      data: payload,
      textRenderer: (d) => {
        const arts = d.artifacts as PackageResult["artifacts"];
        return [
          `Packaged '${String(d.slug)}' from ${path.basename(String(d.inputPath))} (${String(d.toolCount)} tools)`,
          `Artifacts: ${arts.map((a) => `${path.basename(a.path)} (${a.contentHash.slice(0, 19)}...)`).join(", ")}`,
        ].join("\n");
      },
      ndjsonRenderer: renderNdjson,
    };
  },
};

export function registerPackageCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(packageCommand);
}
