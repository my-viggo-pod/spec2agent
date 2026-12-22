import {
  CORE_CLI_TOOL_CATALOG,
  type EmbeddedCliSkillDescriptor,
} from "../../core/cli-tool-catalog.js";
import type { ApiSpecIR } from "../../ir/api-spec-ir.js";
import {
  SUPPORTED_AI_CLIENTS,
  type AiClientTarget,
  type McpServerConfigArtifact,
  type PackagedToolSpec,
  type SkillMcpParityReport,
} from "./types.js";

export {
  SUPPORTED_AI_CLIENTS,
  type AiClientTarget,
  type EmbeddedCliSkillDescriptor,
  type SkillMcpParityReport,
};

export interface ClientManifestFile {
  readonly client: AiClientTarget;
  readonly fileName: string;
  readonly content: Record<string, unknown>;
}

/**
 * CLI 内嵌 Agent Skills 元数据目录（与 Self-MCP 工具共享单一真值目录）
 */
export function getEmbeddedCliSkills(): readonly EmbeddedCliSkillDescriptor[] {
  return CORE_CLI_TOOL_CATALOG;
}

/**
 * Tier-1 六大平台一键导入清单生成器（Claude / VS Code / Cursor / Codex / Dify / GitHub）
 */
export function buildClientImportManifests(params: {
  readonly clients: readonly AiClientTarget[];
  readonly slug: string;
  readonly apiSpec: ApiSpecIR;
  readonly baseUrl: string;
  readonly tools: readonly PackagedToolSpec[];
  readonly mcpArtifact: McpServerConfigArtifact;
}): ClientManifestFile[] {
  const unique = [...new Set(params.clients)];
  const files: ClientManifestFile[] = [];
  const serverEntry = params.mcpArtifact.mcpServers[params.slug] ?? {
    command: "spec2agent",
    args: ["mcp", "--transport", "stdio"],
    env: { API_BASE_URL: params.baseUrl },
  };
  const toolNames = params.tools.map((t) => t.name);

  for (const client of unique) {
    if (client === "claude") {
      files.push({
        client,
        fileName: "claude-mcp.json",
        content: {
          mcpServers: {
            [params.slug]: {
              command: serverEntry.command,
              args: serverEntry.args,
              ...(serverEntry.env ? { env: serverEntry.env } : {}),
            },
          },
          toolNames,
        },
      });
    } else if (client === "dify") {
      files.push({
        client,
        fileName: "dify-tool-provider.json",
        content: {
          schemaVersion: "1.0",
          provider: params.slug,
          label: params.apiSpec.info.title,
          version: params.apiSpec.info.version,
          baseUrl: params.baseUrl,
          auth: { type: "none" },
          tools: params.tools.map((t) => ({
            name: t.name,
            description: t.description,
            method: t.method,
            path: t.path,
            parameters: t.inputSchema,
          })),
        },
      });
    } else if (client === "vscode") {
      files.push({
        client,
        fileName: "vscode-mcp.json",
        content: {
          servers: {
            [params.slug]: {
              type: "stdio",
              command: serverEntry.command,
              args: serverEntry.args,
              ...(serverEntry.env ? { env: serverEntry.env } : {}),
            },
          },
          toolNames,
        },
      });
    } else if (client === "cursor") {
      files.push({
        client,
        fileName: "cursor-mcp.json",
        content: {
          mcpServers: {
            [params.slug]: {
              command: serverEntry.command,
              args: serverEntry.args,
              ...(serverEntry.env ? { env: serverEntry.env } : {}),
            },
          },
          toolNames,
        },
      });
    } else if (client === "codex") {
      files.push({
        client,
        fileName: "codex-mcp.json",
        content: {
          mcp_servers: {
            [params.slug]: {
              command: serverEntry.command,
              args: serverEntry.args,
              ...(serverEntry.env ? { env: serverEntry.env } : {}),
            },
          },
          toolNames,
        },
      });
    } else if (client === "github") {
      files.push({
        client,
        fileName: "github-mcp.json",
        content: {
          mcpServers: {
            [params.slug]: {
              type: "local",
              command: serverEntry.command,
              args: serverEntry.args,
              ...(serverEntry.env ? { env: serverEntry.env } : {}),
            },
          },
          toolNames,
        },
      });
    }
  }

  return files;
}

/**
 * Skill / MCP / 多客户端清单 1:1 工具一致性 Parity 校验
 */
export function verifySkillMcpParity(params: {
  readonly expectedTools: readonly PackagedToolSpec[];
  readonly skillMarkdown?: string;
  readonly mcpArtifact?: McpServerConfigArtifact;
  readonly clientManifests?: readonly ClientManifestFile[];
}): SkillMcpParityReport {
  const expectedNames = params.expectedTools.map((t) => t.name);
  const missingInSkill: string[] = [];
  const missingInMcp: string[] = [];
  const clientMismatches: string[] = [];

  if (params.skillMarkdown !== undefined) {
    for (const name of expectedNames) {
      if (!params.skillMarkdown.includes(`\`${name}\``)) {
        missingInSkill.push(name);
      }
    }
  }

  if (params.mcpArtifact !== undefined) {
    const mcpNames = new Set(params.mcpArtifact.tools.map((t) => t.name));
    for (const name of expectedNames) {
      if (!mcpNames.has(name)) {
        missingInMcp.push(name);
      }
    }
  }

  for (const manifest of params.clientManifests ?? []) {
    const declared =
      manifest.client === "dify"
        ? ((manifest.content.tools as Array<{ name: string }> | undefined) ?? []).map((t) => t.name)
        : ((manifest.content.toolNames as string[] | undefined) ?? []);
    const declaredSet = new Set(declared);
    for (const name of expectedNames) {
      if (!declaredSet.has(name)) {
        clientMismatches.push(`${manifest.client}:${name}`);
      }
    }
  }

  return {
    ok:
      missingInSkill.length === 0 &&
      missingInMcp.length === 0 &&
      clientMismatches.length === 0,
    expectedToolCount: expectedNames.length,
    missingInSkill,
    missingInMcp,
    clientMismatches,
  };
}
