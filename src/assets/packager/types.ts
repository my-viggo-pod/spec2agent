import type { ApiSpecIR } from "../../ir/api-spec-ir.js";

export const SUPPORTED_AI_CLIENTS = [
  "claude",
  "vscode",
  "cursor",
  "codex",
  "dify",
  "github",
] as const;
export type AiClientTarget = (typeof SUPPORTED_AI_CLIENTS)[number];

export type McpGeneratorKind = "builtin" | "openapi-mcp-generator";

export interface McpServerLaunchEntry {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface SkillMcpParityReport {
  readonly ok: boolean;
  readonly expectedToolCount: number;
  readonly missingInSkill: readonly string[];
  readonly missingInMcp: readonly string[];
  readonly clientMismatches: readonly string[];
}

export interface PackagedToolParameter {
  readonly name: string;
  readonly location: "path" | "query" | "header" | "cookie" | "body";
  readonly required: boolean;
  readonly schema: Record<string, unknown>;
  readonly description?: string;
}

export interface PackagedToolSpec {
  readonly name: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS" | "TRACE";
  readonly path: string;
  readonly operationId?: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, Record<string, unknown>>>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
  readonly parameters: readonly PackagedToolParameter[];
  readonly sourceRef?: string;
  readonly callers?: readonly string[];
  readonly callees?: readonly string[];
}

export interface SkillTemplateContext {
  readonly slug: string;
  readonly title: string;
  readonly version: string;
  readonly description: string;
  readonly baseUrl: string;
  readonly apiSpec: ApiSpecIR;
  readonly tools: readonly PackagedToolSpec[];
}

/**
 * 阶段三 Skill 模板生成策略接口（C07 就地冻结，默认 Anthropic SKILL.md 开放标准）
 */
export interface SkillTemplateStrategy {
  readonly id: string;
  renderSkillMarkdown(ctx: SkillTemplateContext): string;
}

export interface McpServerConfigArtifact {
  readonly schemaVersion: "1.0";
  readonly serverMode: "spec-only" | "external-ts";
  readonly runtimeNote?: string;
  readonly serverSlug: string;
  readonly apiTitle: string;
  readonly apiVersion: string;
  readonly baseUrl: string;
  readonly mcpServers: Readonly<Record<string, McpServerLaunchEntry>>;
  readonly tools: ReadonlyArray<{
    readonly name: string;
    readonly description: string;
    readonly inputSchema: PackagedToolSpec["inputSchema"];
    readonly http: {
      readonly method: PackagedToolSpec["method"];
      readonly path: string;
      readonly parameterLocations: Readonly<Record<string, PackagedToolParameter["location"]>>;
    };
    readonly sourceRef?: string;
  }>;
}

export interface SkillsBatchManifest {
  readonly schemaVersion: "1.0";
  readonly format: "spec2agent-skills-batch";
  readonly generatedAt: string;
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly clients: readonly string[];
    readonly skillFile?: string;
    readonly mcpConfigFile?: string;
    readonly toolCount: number;
  }>;
}

export interface PackageRequest {
  readonly inputPath: string;
  readonly workdir: string;
  readonly outputDir: string;
  readonly emitSkill: boolean;
  readonly emitMcp: boolean;
  readonly slug?: string;
  readonly baseUrl?: string;
  readonly strategy?: SkillTemplateStrategy;
  readonly clients?: readonly AiClientTarget[];
  readonly mcpGenerator?: McpGeneratorKind;
  readonly mcpGeneratorCommand?: string;
}

export interface PackagedArtifactDigest {
  readonly kind: "skill" | "mcp-server" | "skills-batch" | "client-manifest";
  readonly path: string;
  readonly contentHash: string;
  readonly bytes: number;
}

export interface ExternalMcpGeneratorSummary {
  readonly generator: "openapi-mcp-generator";
  readonly outputDir: string;
  readonly serverName: string;
  readonly generatedFiles: readonly string[];
  readonly entrypointCommand?: McpServerLaunchEntry;
}

export interface PackageResult {
  readonly inputPath: string;
  readonly outputDir: string;
  readonly slug: string;
  readonly strategyId: string;
  readonly mcpGenerator: McpGeneratorKind;
  readonly toolCount: number;
  readonly tools: readonly PackagedToolSpec[];
  readonly artifacts: readonly PackagedArtifactDigest[];
  readonly parity?: SkillMcpParityReport;
  readonly externalMcpServer?: ExternalMcpGeneratorSummary;
}
