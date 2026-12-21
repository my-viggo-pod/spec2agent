import type { ApiSpecIR } from "../../ir/api-spec-ir.js";
import type {
  AiClientTarget,
  McpServerConfigArtifact,
  PackagedToolSpec,
  SkillsBatchManifest,
} from "./types.js";

/**
 * 构建目标项目 API 的 mcp-server.json（客户端配置 + 可执行 tool 输入规范）
 */
export function buildMcpServerConfigArtifact(params: {
  readonly slug: string;
  readonly apiSpec: ApiSpecIR;
  readonly baseUrl: string;
  readonly tools: readonly PackagedToolSpec[];
}): McpServerConfigArtifact {
  return {
    schemaVersion: "1.0",
    serverSlug: params.slug,
    apiTitle: params.apiSpec.info.title,
    apiVersion: params.apiSpec.info.version,
    baseUrl: params.baseUrl,
    mcpServers: {
      [params.slug]: {
        command: "api-forge",
        args: ["mcp", "--transport", "stdio"],
        env: {
          API_BASE_URL: params.baseUrl,
        },
      },
    },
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
      : ["claude-code", "codex", "cursor"];
  return {
    schemaVersion: "1.0",
    format: "apiforge-skills-batch",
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
