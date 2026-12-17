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

interface PackageCliArgs {
  readonly inputPath: string;
  readonly outputDir: string;
  readonly emitSkill: boolean;
  readonly emitMcp: boolean;
  readonly slug?: string;
  readonly baseUrl?: string;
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

function parsePackageArgs(argv: readonly string[]): PackageCliArgs {
  let inputPath: string | undefined;
  let outputDir = "./assets";
  let skillFlag = false;
  let mcpFlag = false;
  let slug: string | undefined;
  let baseUrl: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--input" || token === "-i" || token.startsWith("--input=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--input");
      inputPath = value;
      i = nextIndex;
      continue;
    }
    if (token.startsWith("-i") && token.length > 2) {
      inputPath = token.slice(2);
      continue;
    }
    if (token === "--output" || token === "-o" || token.startsWith("--output=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--output");
      outputDir = value;
      i = nextIndex;
      continue;
    }
    if (token.startsWith("-o") && token.length > 2) {
      outputDir = token.slice(2);
      continue;
    }
    if (token === "--name" || token.startsWith("--name=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--name");
      slug = value;
      i = nextIndex;
      continue;
    }
    if (token === "--base-url" || token.startsWith("--base-url=")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--base-url");
      baseUrl = value;
      i = nextIndex;
      continue;
    }
    if (token === "--skill") {
      skillFlag = true;
      continue;
    }
    if (token === "--mcp") {
      mcpFlag = true;
      continue;
    }
    throw new WireError("INVALID_ARGUMENT", `Unknown flag '${token}' for package`, {
      hint: "Usage: api-forge package --input <openapi.json> [--name <slug>] [--base-url <url>] [--skill] [--mcp] [--output <dir>]",
    });
  }

  if (!inputPath || inputPath.trim().length === 0) {
    throw new WireError("INVALID_ARGUMENT", "Missing required --input <openapi.json>");
  }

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
