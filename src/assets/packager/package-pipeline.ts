import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { WireError } from "../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import { validateApiSpecIR, type ApiSpecIR } from "../../ir/api-spec-ir.js";
import { computeContentHash } from "../../ir/hash.js";
import { AnthropicSkillTemplateStrategy } from "./anthropic-skill-template.js";
import {
  buildClientImportManifests,
  verifySkillMcpParity,
  type ClientManifestFile,
} from "./client-manifests.js";
import {
  buildMcpServerConfigArtifact,
  buildSkillsBatchManifest,
} from "./mcp-bundle-builder.js";
import { runOpenApiMcpGenerator } from "./openapi-mcp-gen-adapter.js";
import { extractToolsFromApiSpec } from "./openapi-tool-extractor.js";
import { slugifyApiName } from "./tool-name-normalizer.js";
import type {
  ExternalMcpGeneratorSummary,
  McpGeneratorKind,
  PackageRequest,
  PackageResult,
  PackagedArtifactDigest,
} from "./types.js";

function loadApiSpecFileSyncText(raw: string, filePath: string): ApiSpecIR {
  let parsed: unknown;
  const ext = path.extname(filePath).toLowerCase();
  try {
    parsed = ext === ".yaml" || ext === ".yml" ? YAML.parse(raw) : JSON.parse(raw);
  } catch (err) {
    throw new WireError(
      "INVALID_INPUT",
      `Failed to parse OpenAPI spec '${path.basename(filePath)}': ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  return validateApiSpecIR(parsed);
}

export const DEFAULT_PACKAGE_BASE_URL = "http://127.0.0.1:3000";

function resolveDefaultBaseUrl(spec: ApiSpecIR, overrideUrl?: string): string {
  let candidate = process.env.SPEC2AGENT_DEFAULT_BASE_URL?.trim() || DEFAULT_PACKAGE_BASE_URL;
  if (overrideUrl && overrideUrl.trim().length > 0) {
    candidate = overrideUrl.trim();
  } else {
    const firstServer = spec.servers?.[0] as { url?: unknown } | undefined;
    if (firstServer && typeof firstServer.url === "string" && firstServer.url.trim()) {
      candidate = firstServer.url.trim();
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new WireError("INVALID_ARGUMENT", `Invalid API base URL '${candidate}'`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WireError("INVALID_ARGUMENT", `API base URL must use http(s): '${candidate}'`);
  }
  if (parsed.username || parsed.password) {
    throw new WireError(
      "INVALID_ARGUMENT",
      "Embedded credentials in API base URL are prohibited; configure authentication via environment variables",
    );
  }
  return candidate;
}

/**
 * 执行 F4 Skill/MCP 本地自动封装管线（零外部 LLM 与网络依赖，支持 builtin 或上游 openapi-mcp-generator v5）
 */
export async function runPackagePipeline(
  req: PackageRequest,
): Promise<PackageResult> {
  const safeInput = assertWithinWorkdir(req.workdir, req.inputPath);
  const safeOutDir = assertWithinWorkdir(req.workdir, req.outputDir);
  const mcpGenerator: McpGeneratorKind = req.mcpGenerator ?? "builtin";

  let rawText: string;
  try {
    rawText = await fs.readFile(safeInput, "utf8");
  } catch {
    throw new WireError("INVALID_INPUT", `Input OpenAPI file not found: '${req.inputPath}'`);
  }

  const apiSpec = loadApiSpecFileSyncText(rawText, safeInput);
  const slug = req.slug ? slugifyApiName(req.slug) : slugifyApiName(apiSpec.info.title);
  const baseUrl = resolveDefaultBaseUrl(apiSpec, req.baseUrl);
  const tools = extractToolsFromApiSpec(apiSpec);
  const strategy = req.strategy ?? new AnthropicSkillTemplateStrategy();

  await fs.mkdir(safeOutDir, { recursive: true });
  const artifacts: PackagedArtifactDigest[] = [];

  let skillFileRel: string | undefined;
  let mcpFileRel: string | undefined;
  let skillMdContent: string | undefined;
  let mcpArtifactObj: ReturnType<typeof buildMcpServerConfigArtifact> | undefined;
  let externalMcpServer: ExternalMcpGeneratorSummary | undefined;

  if (req.emitSkill) {
    const skillMd = strategy.renderSkillMarkdown({
      slug,
      title: apiSpec.info.title,
      version: apiSpec.info.version,
      description: apiSpec.info.description ?? "",
      baseUrl,
      apiSpec,
      tools,
    });
    skillMdContent = skillMd;
    const skillPath = assertWithinWorkdir(safeOutDir, path.join(safeOutDir, "SKILL.md"));
    await fs.writeFile(skillPath, skillMd, "utf8");
    skillFileRel = "SKILL.md";
    artifacts.push({
      kind: "skill",
      path: skillPath,
      contentHash: computeContentHash(skillMd),
      bytes: Buffer.byteLength(skillMd, "utf8"),
    });
  }

  if (req.emitMcp && mcpGenerator === "openapi-mcp-generator") {
    const extOutDir = assertWithinWorkdir(safeOutDir, path.join(safeOutDir, "mcp-server-ts"));
    const extRes = await runOpenApiMcpGenerator({
      inputPath: safeInput,
      outputDir: extOutDir,
      workdir: req.workdir,
      serverName: slug,
      baseUrl,
      ...(req.mcpGeneratorCommand ? { command: req.mcpGeneratorCommand } : {}),
    });
    externalMcpServer = {
      generator: extRes.generator,
      outputDir: extRes.outputDir,
      serverName: extRes.serverName,
      generatedFiles: extRes.generatedFiles,
      entrypointCommand: extRes.entrypointCommand,
    };
  }

  if (req.emitMcp || (req.clients && req.clients.length > 0)) {
    mcpArtifactObj = buildMcpServerConfigArtifact({
      slug,
      apiSpec,
      baseUrl,
      tools,
      mcpGenerator,
      ...(externalMcpServer?.entrypointCommand
        ? { externalServerEntry: externalMcpServer.entrypointCommand }
        : {}),
    });
  }

  if (req.emitMcp && mcpArtifactObj) {
    const mcpText = `${JSON.stringify(mcpArtifactObj, null, 2)}\n`;
    const mcpPath = assertWithinWorkdir(safeOutDir, path.join(safeOutDir, "mcp-server.json"));
    await fs.writeFile(mcpPath, mcpText, "utf8");
    mcpFileRel = "mcp-server.json";
    artifacts.push({
      kind: "mcp-server",
      path: mcpPath,
      contentHash: computeContentHash(mcpText),
      bytes: Buffer.byteLength(mcpText, "utf8"),
    });
  }

  // 生成 mcp 时同时写出 skills-batch.json 供客户端批量导入
  if (req.emitMcp) {
    const batch = buildSkillsBatchManifest({
      slug,
      apiSpec,
      toolCount: tools.length,
      ...(req.clients && req.clients.length > 0 ? { clients: req.clients } : {}),
      ...(skillFileRel ? { skillFile: skillFileRel } : {}),
      ...(mcpFileRel ? { mcpConfigFile: mcpFileRel } : {}),
    });
    const batchText = `${JSON.stringify(batch, null, 2)}\n`;
    const batchPath = assertWithinWorkdir(safeOutDir, path.join(safeOutDir, "skills-batch.json"));
    await fs.writeFile(batchPath, batchText, "utf8");
    artifacts.push({
      kind: "skills-batch",
      path: batchPath,
      contentHash: computeContentHash(batchText),
      bytes: Buffer.byteLength(batchText, "utf8"),
    });
  }

  // Tier-1 大平台一键导入清单（claude / vscode / cursor / codex / dify / github）
  const clientManifests: ClientManifestFile[] =
    req.clients && req.clients.length > 0 && mcpArtifactObj
      ? buildClientImportManifests({
          clients: req.clients,
          slug,
          apiSpec,
          baseUrl,
          tools,
          mcpArtifact: mcpArtifactObj,
        })
      : [];

  for (const cm of clientManifests) {
    const cmText = cm.serialized ?? `${JSON.stringify(cm.content, null, 2)}\n`;
    const cmPath = assertWithinWorkdir(safeOutDir, path.join(safeOutDir, cm.fileName));
    await fs.writeFile(cmPath, cmText, "utf8");
    artifacts.push({
      kind: "client-manifest",
      path: cmPath,
      contentHash: computeContentHash(cmText),
      bytes: Buffer.byteLength(cmText, "utf8"),
    });
  }

  const parity = verifySkillMcpParity({
    expectedTools: tools,
    ...(skillMdContent !== undefined ? { skillMarkdown: skillMdContent } : {}),
    ...(req.emitMcp && mcpArtifactObj ? { mcpArtifact: mcpArtifactObj } : {}),
    ...(clientManifests.length > 0 ? { clientManifests } : {}),
  });

  return {
    inputPath: safeInput,
    outputDir: safeOutDir,
    slug,
    strategyId: strategy.id,
    mcpGenerator,
    toolCount: tools.length,
    tools,
    artifacts,
    parity,
    ...(externalMcpServer ? { externalMcpServer } : {}),
  };
}
