import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { NdjsonRecord } from "../../core/envelope.js";
import { ExitCodeRegistry, WireError } from "../../core/exit-codes.js";
import { resolvePackageRoot } from "../../core/package-root.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
  CommandHandlerResult,
} from "../../dispatcher/command-dispatcher.js";
import { SELF_MCP_TOOLS, type SelfMcpToolSpec } from "../../mcp/tool-registry.js";
import { parseFlags } from "./arg-utils.js";
import { renderExitCodesTable } from "./exit-codes-cmd.js";

export const FlagDescriptorSchema = z.object({
  name: z.string().min(1),
  type: z.enum(["string", "boolean", "integer", "number", "array", "enum"]),
  default: z.union([z.string(), z.boolean(), z.number(), z.null()]).optional(),
  required: z.boolean(),
  description: z.string().min(1),
  enum: z.array(z.string()).optional(),
});

export const CommandDescriptorSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  status: z.enum(["implemented", "reserved"]),
  mutatingOrIo: z.boolean(),
  wave: z.string().optional(),
  flags: z.array(FlagDescriptorSchema),
});

export const ExitCodeDescriptorSchema = z.object({
  exitCode: z.number().int().min(0).max(9),
  code: z.string().min(1),
  aliases: z.array(z.string()),
  retryable: z.boolean().nullable(),
  risk: z.enum(["none", "low", "medium", "high"]),
  description: z.string().min(1),
});

export const McpToolDescriptorSchema = z.object({
  name: z.string().min(1),
  cliCommand: z.string().min(1),
  description: z.string().min(1),
  required: z.array(z.string()),
  properties: z.array(z.string()),
});

export const DescribeManifestSchema = z.object({
  schemaVersion: z.literal("1.0"),
  name: z.string().min(1),
  version: z.string().min(1),
  platforms: z.array(z.string().min(1)),
  globalFlags: z.array(FlagDescriptorSchema),
  commands: z.array(CommandDescriptorSchema),
  exitCodes: z.array(ExitCodeDescriptorSchema),
  mcpTools: z.array(McpToolDescriptorSchema),
});

export type FlagDescriptor = z.infer<typeof FlagDescriptorSchema>;
export type CommandDescriptor = z.infer<typeof CommandDescriptorSchema>;
export type ExitCodeDescriptor = z.infer<typeof ExitCodeDescriptorSchema>;
export type McpToolDescriptor = z.infer<typeof McpToolDescriptorSchema>;
export type DescribeManifest = z.infer<typeof DescribeManifestSchema>;

const GLOBAL_FLAGS: readonly FlagDescriptor[] = [
  {
    name: "--json",
    type: "boolean",
    default: false,
    required: false,
    description: "Emit single-line JSON SuccessEnvelope to stdout",
  },
  {
    name: "--ndjson",
    type: "boolean",
    default: false,
    required: false,
    description: "Emit newline-delimited JSON records including staged telemetry events",
  },
  {
    name: "--format",
    type: "enum",
    default: "text",
    required: false,
    enum: ["text", "json", "ndjson"],
    description: "Select output wire format (text, json, or ndjson)",
  },
  {
    name: "--dry-run",
    type: "boolean",
    default: false,
    required: false,
    description: "Validate arguments and workdir boundaries without mutating or running side effects",
  },
  {
    name: "--workdir",
    type: "string",
    required: false,
    description: "Restrict all file inputs and outputs to this directory sandbox",
  },
];

const NON_MCP_COMMAND_FLAGS: Readonly<Record<string, readonly FlagDescriptor[]>> = {
  "exit-codes": [],
  describe: [
    {
      name: "--command",
      type: "string",
      required: false,
      description: "Filter manifest output to a single registered CLI command",
    },
  ],
  mcp: [
    {
      name: "--transport",
      type: "enum",
      default: "stdio",
      required: false,
      enum: ["stdio", "http", "sse"],
      description: "MCP transport protocol",
    },
    {
      name: "--tool-mode",
      type: "enum",
      default: "individual",
      required: false,
      enum: ["individual", "dynamic"],
      description: "Expose all tools individually or via dynamic search/execute mode",
    },
    {
      name: "--host",
      type: "string",
      default: "127.0.0.1",
      required: false,
      description: "Bind host for HTTP/SSE transport (loopback enforced by default)",
    },
    {
      name: "--port",
      type: "integer",
      default: 3800,
      required: false,
      description: "Bind port for HTTP/SSE transport",
    },
    {
      name: "--auth-token",
      type: "string",
      required: false,
      description: "Bearer token for HTTP/SSE authentication (falls back to SPEC2AGENT_MCP_TOKEN)",
    },
  ],
  "kb serve-dify": [
    {
      name: "--host",
      type: "string",
      default: "127.0.0.1",
      required: false,
      description: "Bind host for Dify External Knowledge Base server",
    },
    {
      name: "--port",
      type: "integer",
      default: 3810,
      required: false,
      description: "Bind port for Dify External Knowledge Base server",
    },
    {
      name: "--allow-non-loopback",
      type: "boolean",
      default: false,
      required: false,
      description: "Explicitly allow binding on non-loopback interfaces (requires --auth-token)",
    },
    {
      name: "--auth-token",
      type: "string",
      required: false,
      description: "Bearer API key for Dify External Knowledge Base authentication",
    },
    {
      name: "--driver",
      type: "enum",
      default: "auto",
      required: false,
      enum: ["auto", "weknora-lite", "local-sqlite"],
      description: "Backing RAG engine driver",
    },
    {
      name: "--db",
      type: "string",
      required: false,
      description: "SQLite knowledge base file path inside workdir",
    },
    {
      name: "--embedding",
      type: "string",
      required: false,
      description: "Embedding model identifier",
    },
    {
      name: "--embedding-url",
      type: "string",
      required: false,
      description: "Loopback OpenAI-compatible embedding endpoint URL",
    },
    {
      name: "--embedding-engine",
      type: "enum",
      default: "auto",
      required: false,
      enum: ["auto", "noop", "loopback", "local-onnx"],
      description: "Embedding engine selection",
    },
  ],
  publish: [],
};

const EXTRA_CLI_FLAGS: Readonly<Record<string, readonly FlagDescriptor[]>> = {
  parse: [
    { name: "--use-plugins", type: "boolean", default: false, required: false, description: "Enable external parser plugins explicitly" },
    { name: "--plugin", type: "string", required: false, description: "Parser plugin identifier to invoke when --use-plugins is set" },
    { name: "--plugin-dir", type: "string", required: false, description: "Directory containing custom parser plugins" },
  ],
  "read-code": [
    { name: "--no-call-graph", type: "boolean", default: false, required: false, description: "Skip call-graph extraction even when supported" },
  ],
  "export-rag": [
    { name: "--strategy", type: "enum", required: false, enum: ["semantic", "fixed", "hierarchical", "adaptive", "legacy", "parent_child"], description: "Chunking tier strategy override" },
    { name: "--embedding", type: "string", required: false, description: "Embedding model identifier" },
    { name: "--embedding-url", type: "string", required: false, description: "Loopback OpenAI-compatible embedding endpoint URL" },
    { name: "--use-plugins", type: "boolean", default: false, required: false, description: "Enable external output plugins explicitly" },
    { name: "--target-plugin", type: "enum", required: false, enum: ["dify", "ragflow", "static-site"], description: "Target output plugin (requires --use-plugins)" },
    { name: "--target-url", type: "string", required: false, description: "Target endpoint URL for dify/ragflow output plugins" },
    { name: "--target-token", type: "string", required: false, description: "Bearer token for dify/ragflow output plugins" },
    { name: "--dataset-id", type: "string", required: false, description: "Target dataset identifier for dify/ragflow output plugins" },
    { name: "--preview-chunks", type: "boolean", default: false, required: false, description: "Include chunk preview diagnostics in output" },
    { name: "--materialize-chroma", type: "boolean", default: false, required: false, description: "Write materialized ChromaDB collection files" },
  ],
  preview: [
    { name: "--serve", type: "boolean", default: false, required: false, description: "Serve generated preview.html locally on loopback" },
    { name: "--port", type: "integer", required: false, description: "Port for --serve local HTTP preview server" },
  ],
  "gen-mock": [
    { name: "--engine", type: "enum", default: "builtin", required: false, enum: ["builtin", "prism"], description: "Mock generation or server engine" },
    { name: "--serve", type: "boolean", default: false, required: false, description: "Start a local loopback mock HTTP server" },
    { name: "--port", type: "integer", required: false, description: "Port for --serve local mock server" },
  ],
  "gen-eval": [
    { name: "--engine", type: "enum", default: "pytest", required: false, enum: ["pytest", "schemathesis"], description: "Contract test engine selection" },
    { name: "--timeout-ms", type: "integer", required: false, description: "Timeout in milliseconds for external test runner" },
  ],
};

function camelToKebabFlag(key: string): string {
  return `--${key.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()}`;
}

function mcpSchemaToFlags(spec: SelfMcpToolSpec): FlagDescriptor[] {
  const requiredSet = new Set(spec.inputSchema.required ?? []);
  const out: FlagDescriptor[] = [];
  for (const [propName, rawSchema] of Object.entries(spec.inputSchema.properties)) {
    const enumVals = Array.isArray(rawSchema.enum)
      ? rawSchema.enum.filter((v): v is string => typeof v === "string")
      : undefined;
    const rawType = typeof rawSchema.type === "string" ? rawSchema.type : "string";
    const type: FlagDescriptor["type"] = enumVals && enumVals.length > 0
      ? "enum"
      : rawType === "boolean" || rawType === "integer" || rawType === "number" || rawType === "array"
        ? rawType
        : "string";
    const desc =
      typeof rawSchema.description === "string" && rawSchema.description.trim().length > 0
        ? rawSchema.description.trim()
        : `Option ${camelToKebabFlag(propName)}`;
    const defaultVal =
      typeof rawSchema.default === "string" ||
      typeof rawSchema.default === "boolean" ||
      typeof rawSchema.default === "number" ||
      rawSchema.default === null
        ? rawSchema.default
        : undefined;
    out.push({
      name: camelToKebabFlag(propName),
      type,
      ...(defaultVal !== undefined ? { default: defaultVal } : {}),
      required: requiredSet.has(propName),
      description: desc,
      ...(enumVals && enumVals.length > 0 ? { enum: enumVals } : {}),
    });
  }
  return out;
}

function readPackageMeta(): { name: string; version: string } {
  try {
    const pkgPath = path.join(resolvePackageRoot(), "package.json");
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      name?: unknown;
      version?: unknown;
    };
    return {
      name: typeof parsed.name === "string" && parsed.name ? parsed.name : "spec2agent",
      version: typeof parsed.version === "string" && parsed.version ? parsed.version : "0.1.0",
    };
  } catch {
    return { name: "spec2agent", version: "0.1.0" };
  }
}

export function buildDescribeManifest(
  dispatcher: CommandDispatcher,
  filterCommand?: string,
): DescribeManifest {
  const pkg = readPackageMeta();
  const mcpByCliCommand = new Map<string, SelfMcpToolSpec>();
  for (const tool of SELF_MCP_TOOLS) {
    mcpByCliCommand.set(tool.cliCommand, tool);
  }

  const allCommands = dispatcher.listCommands();
  if (filterCommand !== undefined) {
    const exists = allCommands.some((c) => c.name === filterCommand);
    if (!exists) {
      throw new WireError(
        "INVALID_ARGUMENT",
        `Unknown command '${filterCommand}' for describe --command`,
        { hint: `Available commands: ${allCommands.map((c) => c.name).join(", ")}` },
      );
    }
  }

  const selectedCommands =
    filterCommand !== undefined
      ? allCommands.filter((c) => c.name === filterCommand)
      : allCommands;

  const commands: CommandDescriptor[] = selectedCommands.map((def) => {
    const mcpSpec = mcpByCliCommand.get(def.name);
    const baseFlags = mcpSpec
      ? mcpSchemaToFlags(mcpSpec)
      : [...(NON_MCP_COMMAND_FLAGS[def.name] ?? [])];
    const seen = new Set(baseFlags.map((f) => f.name));
    const extras = (EXTRA_CLI_FLAGS[def.name] ?? []).filter((f) => !seen.has(f.name));
    const flags = [...baseFlags, ...extras];
    return {
      name: def.name,
      description: def.description,
      status: def.implemented ? "implemented" : "reserved",
      mutatingOrIo: def.mutatingOrIo,
      ...(def.wave !== undefined ? { wave: def.wave } : {}),
      flags,
    };
  });

  const selectedMcpTools =
    filterCommand !== undefined
      ? SELF_MCP_TOOLS.filter((t) => t.cliCommand === filterCommand)
      : SELF_MCP_TOOLS;

  const mcpTools: McpToolDescriptor[] = selectedMcpTools.map((t) => ({
    name: t.name,
    cliCommand: t.cliCommand,
    description: t.description,
    required: [...(t.inputSchema.required ?? [])],
    properties: Object.keys(t.inputSchema.properties),
  }));

  const exitCodes: ExitCodeDescriptor[] = ExitCodeRegistry.list().map((e) => ({
    exitCode: e.exitCode,
    code: e.code,
    aliases: [...e.aliases],
    retryable: e.retryable,
    risk: e.risk,
    description: e.description,
  }));

  return DescribeManifestSchema.parse({
    schemaVersion: "1.0",
    name: pkg.name,
    version: pkg.version,
    platforms: ["darwin", "linux", "win32"],
    globalFlags: [...GLOBAL_FLAGS],
    commands,
    exitCodes,
    mcpTools,
  });
}

function renderDescribeText(manifest: DescribeManifest): string {
  const lines: string[] = [];
  lines.push(
    `${manifest.name} v${manifest.version} (schema ${manifest.schemaVersion}) — platforms: ${manifest.platforms.join(", ")}`,
  );
  lines.push("");
  lines.push("GLOBAL FLAGS");
  for (const flag of manifest.globalFlags) {
    const defText = flag.default !== undefined ? ` [default: ${String(flag.default)}]` : "";
    lines.push(`  ${flag.name.padEnd(14)} ${flag.type.padEnd(8)} ${flag.description}${defText}`);
  }
  lines.push("");
  lines.push("COMMANDS");
  for (const cmd of manifest.commands) {
    lines.push(
      `  ${cmd.name.padEnd(16)} ${cmd.status.padEnd(12)} ${cmd.mutatingOrIo ? "io  " : "pure"}  ${cmd.description}`,
    );
    if (manifest.commands.length === 1 && cmd.flags.length > 0) {
      for (const flag of cmd.flags) {
        const reqText = flag.required ? "required" : "optional";
        lines.push(`    ${flag.name.padEnd(20)} ${flag.type.padEnd(8)} (${reqText}) ${flag.description}`);
      }
    }
  }
  lines.push("");
  lines.push("EXIT CODES");
  lines.push(renderExitCodesTable(ExitCodeRegistry.list()));
  lines.push("");
  lines.push("MCP TOOLS");
  for (const tool of manifest.mcpTools) {
    lines.push(
      `  ${tool.name.padEnd(26)} -> ${tool.cliCommand.padEnd(16)} required=[${tool.required.join(", ")}]`,
    );
  }
  return lines.join("\n");
}

function renderDescribeNdjson(manifest: DescribeManifest): readonly NdjsonRecord[] {
  return [
    ...manifest.globalFlags.map((flag) => ({ type: "item" as const, kind: "globalFlag", payload: flag })),
    ...manifest.commands.map((cmd) => ({ type: "item" as const, kind: "command", payload: cmd })),
    ...manifest.exitCodes.map((ec) => ({ type: "item" as const, kind: "exitCode", payload: ec })),
    ...manifest.mcpTools.map((tool) => ({ type: "item" as const, kind: "mcpTool", payload: tool })),
    {
      type: "summary" as const,
      name: manifest.name,
      version: manifest.version,
      commandCount: manifest.commands.length,
      exitCodeCount: manifest.exitCodes.length,
      mcpToolCount: manifest.mcpTools.length,
    },
  ];
}

export function createDescribeCommand(
  dispatcher: CommandDispatcher,
): CommandDefinition<DescribeManifest> {
  return {
    name: "describe",
    description: "Inspect machine-readable CLI commands, flags, exit codes, and Self-MCP tools",
    implemented: true,
    mutatingOrIo: false,
    handler(ctx: CommandContext): CommandHandlerResult<DescribeManifest> {
      const parsed = parseFlags(ctx.argv, { value: ["--command"], hint: "Usage: spec2agent describe [--command <name>] [--json|--ndjson]" }, "describe");
      const filterCommand = parsed.values.get("--command");
      const manifest = buildDescribeManifest(dispatcher, filterCommand);
      return {
        data: manifest,
        textRenderer: (d) => renderDescribeText(d),
        ndjsonRenderer: (d) => renderDescribeNdjson(d),
      };
    },
  };
}

export function registerDescribeCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(createDescribeCommand(dispatcher));
}
