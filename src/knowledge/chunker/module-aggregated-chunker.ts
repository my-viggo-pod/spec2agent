import { ApiSpecIRSchema, type ApiSpecIR } from "../../ir/api-spec-ir.js";
import { DocumentIRSchema } from "../../ir/document-ir.js";
import { computeContentHash } from "../../ir/hash.js";
import type {
  ChunkingConfig,
  ChunkingStrategy,
  ChunkRecord,
  ChunkSplitOutput,
  ChunkTier,
} from "../types.js";
import { attachHintsToChunks } from "./retrieval-hints.js";
import { splitByHeadings, splitRecursively } from "./text-chunkers.js";
import { estimateTokens } from "./token-estimator.js";

const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"] as const;

function resolveModuleKey(apiPath: string, tags: readonly string[] | undefined): string {
  if (tags && tags.length > 0 && tags[0]!.trim().length > 0) {
    return tags[0]!.trim().toLowerCase();
  }
  const segs = apiPath
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^v\d+$/i.test(s) && !s.startsWith("{"));
  return (segs[0] ?? "default").toLowerCase();
}

/**
 * O05 C1 非默认 ChunkingStrategy 扩展实现：
 * 领域/模块聚合切分策略 —— 按 OpenAPI tag / 路径一级模块聚合端点（或按 Markdown 顶层模块聚合），
 * 保持与 AdaptiveChunkingStrategy 相同的 ChunkSplitOutput 与 SplitDiagnostics 契约
 */
export class ModuleAggregatedChunkingStrategy implements ChunkingStrategy {
  public readonly id = "module-aggregated-chunker";
  public readonly supportedTiers: readonly ChunkTier[] = [
    "endpoint",
    "model",
    "heading",
    "recursive",
  ];

  public splitWithDiagnostics(
    input: unknown,
    sourcePath: string,
    config: ChunkingConfig = {},
  ): ChunkSplitOutput {
    const withHints = config.withRetrievalHints ?? false;
    const capChars = config.previewCapChars ?? Number.POSITIVE_INFINITY;
    const capChunks = config.previewCapChunks ?? Number.POSITIVE_INFINITY;

    const specCheck = ApiSpecIRSchema.safeParse(input);
    if (specCheck.success) {
      const chunks = this.chunkOpenApiByModule(specCheck.data, sourcePath);
      const hinted = attachHintsToChunks(chunks, withHints);
      return this.finalize(hinted, "endpoint", ["endpoint", "model"], capChars, capChunks);
    }

    let rawText = "";
    const docCheck = DocumentIRSchema.safeParse(input);
    if (docCheck.success) {
      rawText = docCheck.data.sections
        .map((s) => `${"#".repeat(Math.max(1, s.level))} ${s.title}\n\n${s.content}`)
        .join("\n\n");
    } else if (typeof input === "string") {
      rawText = input;
    } else {
      rawText = JSON.stringify(input, null, 2) ?? "";
    }

    const headingChunks = splitByHeadings(
      rawText,
      sourcePath,
      config.headingMaxTokens ?? 1536,
      config.headingOverlapTokens ?? 128,
      "heading",
    );
    if (headingChunks.length > 0) {
      return this.finalize(
        attachHintsToChunks(headingChunks, withHints),
        "heading",
        ["heading", "recursive"],
        capChars,
        capChunks,
      );
    }

    const fallback = splitRecursively(
      rawText,
      sourcePath,
      config.recursiveMaxTokens ?? 768,
      config.recursiveOverlapTokens ?? 128,
      "doc",
    );
    return this.finalize(
      attachHintsToChunks(fallback, withHints),
      "recursive",
      ["heading", "recursive"],
      capChars,
      capChunks,
      [{ tier: "heading", reason: "No module headings detected; fell back to recursive chunking" }],
    );
  }

  private chunkOpenApiByModule(spec: ApiSpecIR, sourcePath: string): ChunkRecord[] {
    const groups = new Map<string, string[]>();
    const groupEndpoints = new Map<string, string[]>();

    for (const [apiPath, pathItem] of Object.entries(spec.paths)) {
      for (const method of HTTP_METHODS) {
        const op = pathItem[method];
        if (!op) continue;
        const mod = resolveModuleKey(apiPath, op.tags);
        const list = groups.get(mod) ?? [];
        const eps = groupEndpoints.get(mod) ?? [];
        const sig = `${method.toUpperCase()} ${apiPath}`;
        eps.push(sig);
        list.push(
          [
            `### ${sig}`,
            ...(op.operationId ? [`- operationId: ${op.operationId}`] : []),
            ...(op.summary ? [`- summary: ${op.summary}`] : []),
            ...(op.description ? [`- description: ${op.description}`] : []),
          ].join("\n"),
        );
        groups.set(mod, list);
        groupEndpoints.set(mod, eps);
      }
    }

    const chunks: ChunkRecord[] = [];
    let idx = 0;
    for (const [mod, entries] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const text = [
        `# API Module: ${mod} (${spec.info.title} v${spec.info.version})`,
        "",
        ...entries,
      ].join("\n");
      const eps = groupEndpoints.get(mod) ?? [];
      chunks.push({
        id: `api-forge::module::${mod}::${idx}`,
        text,
        tokenCount: estimateTokens(text),
        chunkType: "endpoint",
        sourcePath,
        contentHash: computeContentHash(text),
        endpoint: eps[0],
        chunkIndex: idx,
        startOffset: 0,
        endOffset: text.length,
      });
      idx += 1;
    }

    // 附加模型汇总块（若存在 schemas）
    const schemas = (spec.components?.schemas ?? {}) as Record<string, unknown>;
    const schemaNames = Object.keys(schemas).sort();
    if (schemaNames.length > 0) {
      const modelText = [
        `# Models (${spec.info.title} v${spec.info.version})`,
        ...schemaNames.map((name) => `## ${name}\n${JSON.stringify(schemas[name])}`),
      ].join("\n\n");
      chunks.push({
        id: `api-forge::module::models::${idx}`,
        text: modelText,
        tokenCount: estimateTokens(modelText),
        chunkType: "model",
        sourcePath,
        contentHash: computeContentHash(modelText),
        schemaName: schemaNames[0],
        chunkIndex: idx,
        startOffset: 0,
        endOffset: modelText.length,
      });
    }

    return chunks;
  }

  private finalize(
    chunks: ChunkRecord[],
    selectedTier: ChunkTier,
    tierChain: ChunkTier[],
    capChars: number,
    capChunks: number,
    rejected: Array<{ tier: ChunkTier; reason: string }> = [],
  ): ChunkSplitOutput {
    let accChars = 0;
    let truncated = false;
    const bounded: ChunkRecord[] = [];
    for (const c of chunks) {
      if (bounded.length >= capChunks || (accChars + c.text.length > capChars && bounded.length > 0)) {
        truncated = true;
        break;
      }
      bounded.push(c);
      accChars += c.text.length;
    }
    return {
      chunks: bounded,
      diagnostics: {
        selectedTier,
        tierChain,
        rejected,
        truncated,
        totalChars: accChars,
        totalChunks: bounded.length,
      },
    };
  }
}
