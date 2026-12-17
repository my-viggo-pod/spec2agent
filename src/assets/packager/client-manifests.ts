import type { ApiSpecIR } from "../../ir/api-spec-ir.js";
import {
  SUPPORTED_AI_CLIENTS,
  type AiClientTarget,
  type McpServerConfigArtifact,
  type PackagedToolSpec,
  type SkillMcpParityReport,
} from "./types.js";

export { SUPPORTED_AI_CLIENTS, type AiClientTarget, type SkillMcpParityReport };

export interface ClientManifestFile {
  readonly client: AiClientTarget;
  readonly fileName: string;
  readonly content: Record<string, unknown>;
}

export interface EmbeddedCliSkillDescriptor {
  readonly id: string;
  readonly cliCommand: string;
  readonly mcpToolName: string;
  readonly description: string;
}

/**
 * WeKnora #12 蓝本：CLI 内嵌 Agent Skills 元数据目录（与 Self-MCP 工具 1:1 对齐）
 */
export function getEmbeddedCliSkills(): readonly EmbeddedCliSkillDescriptor[] {
  return [
    {
      id: "apiforge-parse",
      cliCommand: "parse",
      mcpToolName: "apiforge_parse",
      description: "Parse multi-format API documents or URLs into canonical DocumentIR/OpenAPI",
    },
    {
      id: "apiforge-read-code",
      cliCommand: "read-code",
      mcpToolName: "apiforge_read_code",
      description: "Analyze TS/JS/Python/Go source code into OpenAPI 3.0.3 and CallGraphIR",
    },
    {
      id: "apiforge-export-rag",
      cliCommand: "export-rag",
      mcpToolName: "apiforge_export_rag",
      description: "Chunk and export RAG knowledge bundles (ChromaDB / JSONL)",
    },
    {
      id: "apiforge-kb-query",
      cliCommand: "kb query",
      mcpToolName: "apiforge_kb_query",
      description: "Query domain-isolated local knowledge base with weighted RRF and BM25 fallback",
    },
    {
      id: "apiforge-gen-mock",
      cliCommand: "gen-mock",
      mcpToolName: "apiforge_gen_mock",
      description: "Generate deterministic 200/4xx/5xx mock bundles from OpenAPI specs",
    },
    {
      id: "apiforge-gen-eval",
      cliCommand: "gen-eval",
      mcpToolName: "apiforge_gen_eval",
      description: "Generate pytest API contract suites and execute smoke loops",
    },
    {
      id: "apiforge-preview",
      cliCommand: "preview",
      mcpToolName: "apiforge_preview",
      description: "Build self-contained offline preview.html documentation",
    },
    {
      id: "apiforge-package",
      cliCommand: "package",
      mcpToolName: "apiforge_package",
      description: "Package target OpenAPI specs into SKILL.md, mcp-server.json, and client manifests",
    },
  ];
}

/**
 * O06 C4 多 AI 客户端一键导入清单生成器（Dify / Cline / Continue / VS Code）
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
    command: "api-forge",
    args: ["mcp", "--transport", "stdio"],
    env: { APIFORGE_TARGET_BASE_URL: params.baseUrl },
  };

  for (const client of unique) {
    if (client === "claude") {
      // Claude Code 消费标准 SKILL.md + mcp-server.json + skills-batch.json
      continue;
    }
    if (client === "dify") {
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
    } else if (client === "cline") {
      files.push({
        client,
        fileName: "cline-mcp-settings.json",
        content: {
          mcpServers: {
            [params.slug]: {
              command: serverEntry.command,
              args: serverEntry.args,
              ...(serverEntry.env ? { env: serverEntry.env } : {}),
              disabled: false,
              autoApprove: params.tools.filter((t) => t.method === "GET").map((t) => t.name),
            },
          },
          toolNames: params.tools.map((t) => t.name),
        },
      });
    } else if (client === "continue") {
      files.push({
        client,
        fileName: "continue-config.json",
        content: {
          name: params.slug,
          version: params.apiSpec.info.version,
          mcpServers: [
            {
              name: params.slug,
              command: serverEntry.command,
              args: serverEntry.args,
              ...(serverEntry.env ? { env: serverEntry.env } : {}),
            },
          ],
          toolNames: params.tools.map((t) => t.name),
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
          toolNames: params.tools.map((t) => t.name),
        },
      });
    }
  }

  return files;
}

/**
 * WeKnora #12 蓝本：Skill / MCP / 多客户端清单 1:1 工具一致性 Parity 校验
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
    let manifestNames: string[] = [];
    if (manifest.client === "dify") {
      const tools = manifest.content.tools as Array<{ name: string }> | undefined;
      manifestNames = (tools ?? []).map((t) => t.name);
    } else {
      manifestNames = (manifest.content.toolNames as string[] | undefined) ?? [];
    }
    const set = new Set(manifestNames);
    for (const name of expectedNames) {
      if (!set.has(name)) {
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
