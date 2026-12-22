import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import {
  SUPPORTED_AI_CLIENTS,
  type AiClientTarget,
} from "../../assets/packager/client-manifests.js";
import { EnterpriseSkillTemplateStrategy } from "../../assets/packager/enterprise-skill-template.js";
import { runPackagePipeline } from "../../assets/packager/package-pipeline.js";
import type { McpGeneratorKind, PackageResult } from "../../assets/packager/types.js";
import { parseCsvFlag, parseEnumFlag, parseFlags } from "./arg-utils.js";

type SkillTemplateKind = "anthropic" | "enterprise";

interface PackageCliArgs {
  readonly inputPath: string;
  readonly outputDir: string;
  readonly emitSkill: boolean;
  readonly emitMcp: boolean;
  readonly slug?: string;
  readonly baseUrl?: string;
  readonly template: SkillTemplateKind;
  readonly clients?: readonly AiClientTarget[];
  readonly mcpGenerator: McpGeneratorKind;
}

function parsePackageArgs(argv: readonly string[]): PackageCliArgs {
  const f = parseFlags(
    argv,
    {
      value: [
        "--input",
        "--output",
        "--name",
        "--base-url",
        "--template",
        "--clients",
        "--mcp-generator",
      ],
      bool: ["--skill", "--mcp"],
      aliases: { "-i": "--input", "-o": "--output" },
      hint: "Usage: spec2agent package --input <openapi.json> [--name <slug>] [--base-url <url>] [--template anthropic|enterprise] [--clients claude,vscode,cursor,codex,dify,github|all] [--mcp-generator builtin|openapi-mcp-generator] [--skill] [--mcp] [--output <dir>]",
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
  const template = parseEnumFlag<SkillTemplateKind>(
    f.values.get("--template"),
    "--template",
    ["anthropic", "enterprise"],
    "anthropic",
  );
  const mcpGenerator = parseEnumFlag<McpGeneratorKind>(
    f.values.get("--mcp-generator"),
    "--mcp-generator",
    ["builtin", "openapi-mcp-generator"],
    "builtin",
  );
  const rawClientsValue = f.values.get("--clients");
  let clients: readonly AiClientTarget[] | undefined;
  if (rawClientsValue !== undefined) {
    const rawClients = parseCsvFlag(rawClientsValue);
    if (!rawClients || rawClients.length === 0) {
      throw new WireError(
        "INVALID_ARGUMENT",
        `Flag '--clients' cannot be empty. Expected one of: ${SUPPORTED_AI_CLIENTS.join(", ")}, all`,
      );
    }
    const validated: AiClientTarget[] = [];
    let hasAll = false;
    for (const c of rawClients) {
      if (c === "all") {
        hasAll = true;
        continue;
      }
      if (!(SUPPORTED_AI_CLIENTS as readonly string[]).includes(c)) {
        throw new WireError(
          "INVALID_ARGUMENT",
          `Unknown --clients entry '${c}'. Expected one of: ${SUPPORTED_AI_CLIENTS.join(", ")}, all`,
        );
      }
      validated.push(c as AiClientTarget);
    }
    clients = hasAll ? SUPPORTED_AI_CLIENTS : validated;
  }
  const skillFlag = f.bools.has("--skill");
  const mcpFlag = f.bools.has("--mcp");
  const emitAll = !skillFlag && !mcpFlag;

  return {
    inputPath,
    outputDir,
    emitSkill: emitAll || skillFlag,
    emitMcp: emitAll || mcpFlag,
    template,
    mcpGenerator,
    ...(clients ? { clients } : {}),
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
    mcpGenerator: res.mcpGenerator,
    toolCount: res.toolCount,
    tools: res.tools,
    artifacts: res.artifacts,
    ...(res.parity ? { parity: res.parity } : {}),
    ...(res.externalMcpServer ? { externalMcpServer: res.externalMcpServer } : {}),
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
      mcpGenerator: data.mcpGenerator,
      toolCount: data.toolCount,
      artifacts,
    },
  });
  return records;
}

export const packageCommand: CommandDefinition<Record<string, unknown>> = {
  name: "package",
  description:
    "Generate Anthropic SKILL.md, mcp-server.json, skills-batch.json, executable MCP servers, and Tier-1 client manifests from OpenAPI",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 3 (C14)",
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
      mcpGenerator: parsed.mcpGenerator,
      ...(parsed.template === "enterprise"
        ? { strategy: new EnterpriseSkillTemplateStrategy() }
        : {}),
      ...(parsed.clients ? { clients: parsed.clients } : {}),
      ...(parsed.slug !== undefined ? { slug: parsed.slug } : {}),
      ...(parsed.baseUrl !== undefined ? { baseUrl: parsed.baseUrl } : {}),
    });

    const payload = buildPayload(res);
    return {
      data: payload,
      textRenderer: (d) => {
        const arts = d.artifacts as PackageResult["artifacts"];
        return [
          `Packaged '${String(d.slug)}' from ${path.basename(String(d.inputPath))} (${String(d.toolCount)} tools, generator=${String(d.mcpGenerator)})`,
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
