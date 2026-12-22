import type { ApiSpecIR } from "../../ir/api-spec-ir.js";
import type {
  AiClientTarget,
  McpGeneratorKind,
  McpServerConfigArtifact,
  McpServerLaunchEntry,
  PackagedToolSpec,
  SkillsBatchManifest,
} from "./types.js";

const SPEC_ONLY_RUNTIME_NOTE =
  "Builtin mode emits a spec-only tool bundle without scaffolding a target-API MCP server binary. Re-run with --mcp-generator openapi-mcp-generator to generate a runnable TypeScript MCP server, or point your client config at your target-API MCP server.";

/**
 * 构建目标项目 API 的 mcp-server.json（区分 spec-only 规范包与外部生成的真实可执行 MCP Server）
 */
export function buildMcpServerConfigArtifact(params: {
  readonly slug: string;
  readonly apiSpec: ApiSpecIR;
  readonly baseUrl: string;
  readonly tools: readonly PackagedToolSpec[];
  readonly mcpGenerator?: McpGeneratorKind;
  readonly externalServerEntry?: McpServerLaunchEntry;
}): McpServerConfigArtifact {
  const isExternal =
    params.mcpGenerator === "openapi-mcp-generator" && params.externalServerEntry !== undefined;
  return {
    schemaVersion: "1.0",
    serverMode: isExternal ? "external-ts" : "spec-only",
    ...(isExternal ? {} : { runtimeNote: SPEC_ONLY_RUNTIME_NOTE }),
    serverSlug: params.slug,
    apiTitle: params.apiSpec.info.title,
    apiVersion: params.apiSpec.info.version,
    baseUrl: params.baseUrl,
    mcpServers: isExternal
      ? {
          [params.slug]: params.externalServerEntry!,
        }
      : {},
    tools: params.tools.map((t) => {
      const parameterLocations: Record<string, "path" | "query" | "header" | "cookie" | "body"> = {};
      for (const p of t.parameters) {
        parameterLocations[p.name] = p.location;
      }
      return {
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        http: {
          method: t.method,
          path: t.path,
          parameterLocations,
        },
        ...(t.sourceRef ? { sourceRef: t.sourceRef } : {}),
      };
    }),
  };
}

/**
 * 构建供 Tier-1 客户端消费的 skills-batch.json 批量导入清单
 */
export function buildSkillsBatchManifest(params: {
  readonly slug: string;
  readonly apiSpec: ApiSpecIR;
  readonly toolCount: number;
  readonly clients?: readonly AiClientTarget[];
  readonly skillFile?: string;
  readonly mcpConfigFile?: string;
}): SkillsBatchManifest {
  const targetClients =
    params.clients && params.clients.length > 0
      ? [...new Set(params.clients)]
      : ["claude", "codex", "cursor"];
  return {
    schemaVersion: "1.0",
    format: "spec2agent-skills-batch",
    generatedAt: new Date().toISOString(),
    items: [
      {
        id: `skill-${params.slug}`,
        name: params.slug,
        description:
          params.apiSpec.info.description ??
          `${params.apiSpec.info.title} (${params.apiSpec.info.version})`,
        clients: targetClients,
        ...(params.skillFile ? { skillFile: params.skillFile } : {}),
        ...(params.mcpConfigFile ? { mcpConfigFile: params.mcpConfigFile } : {}),
        toolCount: params.toolCount,
      },
    ],
  };
}
