import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { WireError } from "../../../core/exit-codes.js";
import { validateApiSpecIR, type ApiSpecIR } from "../../../ir/api-spec-ir.js";
import { validateDocumentIR, type DocumentSection } from "../../../ir/document-ir.js";
import { computeContentHash } from "../../../ir/hash.js";
import {
  buildApiSpecFromDocument,
  extractEndpointCandidates,
} from "../markdown-structurer.js";
import type { ParseRequest, ParserStrategy, ParserStrategyOutput } from "../types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function renderOpenApiAsMarkdown(spec: ApiSpecIR): string {
  const lines: string[] = [
    `# ${spec.info.title}`,
    "",
    `- Version: \`${spec.info.version}\``,
    `- OpenAPI: \`${spec.openapi}\``,
    "",
  ];
  if (spec.info.description) {
    lines.push(spec.info.description, "");
  }
  lines.push("## Endpoints", "");
  for (const [apiPath, pathItem] of Object.entries(spec.paths)) {
    const methods = [
      "get",
      "post",
      "put",
      "patch",
      "delete",
      "head",
      "options",
      "trace",
    ] as const;
    for (const method of methods) {
      const op = pathItem[method];
      if (!op) continue;
      lines.push(`### ${method.toUpperCase()} ${apiPath}`, "");
      if (op.summary) {
        lines.push(op.summary, "");
      }
      if (op.description) {
        lines.push(op.description, "");
      }
    }
  }
  return lines.join("\n");
}

function flattenObjectToSections(
  parsed: unknown,
  rawText: string,
): DocumentSection[] {
  if (!isRecord(parsed)) {
    return [
      {
        id: "cfg-1",
        title: "Document",
        level: 1,
        content: rawText.trim(),
        pageOrLineRef: "L1",
      },
    ];
  }
  const keys = Object.keys(parsed);
  if (keys.length === 0) {
    return [
      {
        id: "cfg-1",
        title: "Empty Config",
        level: 1,
        content: "{}",
        pageOrLineRef: "L1",
      },
    ];
  }
  return keys.map((key, idx) => ({
    id: `cfg-${idx + 1}`,
    title: key,
    level: 2,
    content: JSON.stringify(parsed[key], null, 2) ?? String(parsed[key]),
    pageOrLineRef: `key:${key}`,
  }));
}

/**
 * 原生 YAML / JSON / OpenAPI 配置直读解析器
 */
export class NativeConfigParserStrategy implements ParserStrategy {
  public readonly id = "native-config";
  public readonly supportedFormats = ["yaml", "json", "openapi"] as const;
  public readonly priority = 10;

  public canHandle(_inputPath: string, detectedFormat: string): boolean {
    return (
      detectedFormat === "yaml" ||
      detectedFormat === "json" ||
      detectedFormat === "openapi"
    );
  }

  public async parse(req: ParseRequest): Promise<ParserStrategyOutput> {
    const tExtract = Date.now();
    const raw = await fs.readFile(req.inputPath, "utf8");
    const extractMs = Math.max(0, Date.now() - tExtract);

    const tStruct = Date.now();
    let parsed: unknown;
    try {
      if (req.detectedFormat === "json") {
        parsed = JSON.parse(raw);
      } else {
        parsed = YAML.parse(raw);
      }
    } catch (err) {
      throw new WireError(
        "PARSE_FAILED",
        `Failed to parse ${req.detectedFormat.toUpperCase()} file '${path.basename(req.inputPath)}': ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    const contentHash = computeContentHash(raw);
    const docId = `doc-${contentHash.slice("sha256:".length, "sha256:".length + 12)}`;
    const provenance = {
      artifactId: docId,
      sourcePath: req.inputPath,
      contentHash,
      producer: `api-forge/${this.id}`,
      producedAt: new Date().toISOString(),
      pageOrLineRef: `L1-L${raw.split(/\r?\n/).length}`,
    };

    let apiSpec: ApiSpecIR | undefined;
    let sourceFormat = req.detectedFormat;
    let markdown: string;
    let sections: DocumentSection[];

    if (
      isRecord(parsed) &&
      typeof parsed.openapi === "string" &&
      parsed.openapi.startsWith("3.") &&
      isRecord(parsed.info) &&
      isRecord(parsed.paths)
    ) {
      // 统一将 OpenAPI 3.0.x 规范化对齐 ApiSpecIR（openapi: "3.0.3"）
      const normalized = {
        ...parsed,
        openapi: "3.0.3" as const,
        info: {
          ...parsed.info,
          "x-provenance": provenance,
        },
      };
      apiSpec = validateApiSpecIR(normalized);
      sourceFormat = "openapi";
      markdown = renderOpenApiAsMarkdown(apiSpec);
      sections = Object.entries(apiSpec.paths).map(([apiPath, item], idx) => ({
        id: `openapi-${idx + 1}`,
        title: apiPath,
        level: 2,
        content: JSON.stringify(item, null, 2),
        pageOrLineRef: `paths.${apiPath}`,
      }));
      if (sections.length === 0) {
        sections = [
          {
            id: "openapi-1",
            title: apiSpec.info.title,
            level: 1,
            content: apiSpec.info.description ?? apiSpec.info.title,
            pageOrLineRef: "info",
          },
        ];
      }
    } else {
      sections = flattenObjectToSections(parsed, raw);
      markdown = [
        `# ${path.basename(req.inputPath)}`,
        "",
        "```" + (req.detectedFormat === "json" ? "json" : "yaml"),
        raw.trim(),
        "```",
        "",
      ].join("\n");
    }

    const endpoints = apiSpec
      ? Object.entries(apiSpec.paths).flatMap(([p, item]) => {
          const methods = [
            "get",
            "post",
            "put",
            "patch",
            "delete",
            "head",
            "options",
            "trace",
          ] as const;
          return methods
            .filter((m) => item[m] !== undefined)
            .map((m) => ({
              method: m.toUpperCase() as "GET",
              path: p,
              ...(item[m]?.summary ? { summary: item[m]!.summary } : {}),
              sourceRef: item[m]?.["x-source-ref"] ?? `paths.${p}.${m}`,
            }));
        })
      : extractEndpointCandidates(raw, req.inputPath);

    const document = validateDocumentIR({
      docId,
      sourceFormat,
      classification: "structured",
      sections,
      ...(endpoints.length > 0 ? { extractedEndpoints: endpoints } : {}),
      provenance,
    });

    if (!apiSpec) {
      apiSpec = buildApiSpecFromDocument(document);
    }

    const structureMs = Math.max(0, Date.now() - tStruct);

    return {
      document,
      markdown,
      apiSpec,
      spans: [
        { stage: "classify", durationMs: 0, detail: { format: sourceFormat } },
        { stage: "extract", durationMs: extractMs, detail: { bytes: Buffer.byteLength(raw) } },
        { stage: "ocr", durationMs: 0, detail: { skipped: true } },
        { stage: "structure", durationMs: structureMs, detail: { sections: sections.length } },
      ],
    };
  }
}
