import path from "node:path";
import {
  validateApiSpecIR,
  type ApiSpecIR,
  type ApiSpecOperation,
  type ApiSpecPathItem,
} from "../../ir/api-spec-ir.js";
import { computeContentHash } from "../../ir/hash.js";
import type {
  AstExtractionResult,
  AstSymbol,
  GraphEnrichmentResult,
  GraphRouteBinding,
} from "./types.js";

function findMatchingAstSymbol(
  binding: GraphRouteBinding,
  symbols: readonly AstSymbol[],
): AstSymbol | undefined {
  if (binding.handlerQualifiedName) {
    const exact = symbols.find(
      (s) =>
        s.qualifiedName === binding.handlerQualifiedName ||
        s.qualifiedName.endsWith(`.${binding.handlerName ?? ""}`),
    );
    if (exact) return exact;
  }
  if (binding.handlerName) {
    return symbols.find(
      (s) =>
        (s.kind === "function" || s.kind === "method") &&
        s.name === binding.handlerName,
    );
  }
  return undefined;
}

function buildOperationFromSymbol(
  binding: GraphRouteBinding,
  symbol: AstSymbol | undefined,
): ApiSpecOperation {
  const pathParamNames = new Set<string>(
    [...binding.path.matchAll(/[:{]([A-Za-z0-9_]+)}?/g)].map((m) => m[1]!),
  );

  if (!symbol) {
    // 仅有 HANDLES（无 AST 签名，降级）-> description = "待补充参数类型"
    const pathParams = [...pathParamNames].map((name) => ({
      name,
      in: "path",
      required: true,
      schema: { type: "string" },
    }));
    return {
      operationId:
        binding.handlerName ??
        `${binding.method.toLowerCase()}_${binding.path.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "root"}`,
      description: "待补充参数类型",
      ...(pathParams.length > 0 ? { parameters: pathParams } : {}),
      responses: {
        "200": { description: "Success" },
      },
      ...(binding.callers ? { "x-callers": [...binding.callers] } : {}),
      ...(binding.callees ? { "x-callees": [...binding.callees] } : {}),
      ...(binding.filePath
        ? {
            "x-source-ref": `${path.basename(binding.filePath)}:L${binding.line ?? 1}`,
          }
        : {}),
    };
  }

  const parameters: Array<Record<string, unknown>> = [];
  let requestBody: Record<string, unknown> | undefined;
  const isBodyMethod =
    binding.method === "POST" ||
    binding.method === "PUT" ||
    binding.method === "PATCH";

  for (const param of symbol.parameters ?? []) {
    if (pathParamNames.has(param.name)) {
      parameters.push({
        name: param.name,
        in: "path",
        required: true,
        schema: param.schema,
        ...(param.description ? { description: param.description } : {}),
      });
    } else if (
      isBodyMethod &&
      (param.schema.type === "object" ||
        param.name === "body" ||
        param.name === "payload" ||
        param.name === "input")
    ) {
      requestBody = {
        required: !param.optional,
        content: {
          "application/json": {
            schema: param.schema,
          },
        },
      };
    } else {
      parameters.push({
        name: param.name,
        in: "query",
        required: !param.optional,
        schema: param.schema,
        ...(param.description ? { description: param.description } : {}),
      });
    }
  }

  return {
    operationId: symbol.name,
    ...(symbol.tsdoc.summary ? { summary: symbol.tsdoc.summary } : {}),
    ...(symbol.tsdoc.description ? { description: symbol.tsdoc.description } : {}),
    ...(symbol.tsdoc.deprecated ? { deprecated: true } : {}),
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(requestBody ? { requestBody } : {}),
    responses: {
      "200": {
        description: symbol.tsdoc.returns ?? "OK",
        content: {
          "application/json": {
            schema: symbol.returnSchema,
          },
        },
      },
    },
    ...(binding.callers ? { "x-callers": [...binding.callers] } : {}),
    ...(binding.callees ? { "x-callees": [...binding.callees] } : {}),
    "x-source-ref": `${symbol.relativeFile}:L${symbol.line}`,
  };
}

/**
 * 第三层 OpenApiFusionEngine：
 * 融合 AST 提取符号与 codebase-memory-mcp 图谱绑定，输出标准 ApiSpecIR 与 api.md
 */
export function fuseToApiSpecAndMarkdown(
  ast: AstExtractionResult,
  graph: GraphEnrichmentResult,
): { apiSpec: ApiSpecIR; markdown: string } {
  const paths: Record<string, ApiSpecPathItem> = {};
  const schemas: Record<string, Record<string, unknown>> = {};

  // 1. 仅 AST 签名中的 Interface / Type / Enum 映射至 components.schemas
  for (const sym of ast.symbols) {
    if (sym.kind === "interface" || sym.kind === "type" || sym.kind === "enum") {
      schemas[sym.name] = {
        ...sym.returnSchema,
        ...(sym.tsdoc.description ? { description: sym.tsdoc.description } : {}),
      };
    }
  }

  // 2. 合并路由绑定：图谱 HANDLES 优先，静态 AST 路由作无图补充
  const mergedBindings = new Map<string, GraphRouteBinding>();
  for (const staticRoute of ast.staticRoutes) {
    mergedBindings.set(`${staticRoute.method} ${staticRoute.path}`, staticRoute);
  }
  for (const graphRoute of graph.routeBindings) {
    const key = `${graphRoute.method} ${graphRoute.path}`;
    const prev = mergedBindings.get(key);
    mergedBindings.set(key, {
      ...prev,
      ...graphRoute,
      handlerName: graphRoute.handlerName ?? prev?.handlerName,
    });
  }

  for (const binding of mergedBindings.values()) {
    const matchedSymbol = findMatchingAstSymbol(binding, ast.symbols);
    const op = buildOperationFromSymbol(binding, matchedSymbol);
    const methodKey = binding.method.toLowerCase() as
      | "get"
      | "post"
      | "put"
      | "patch"
      | "delete"
      | "head"
      | "options"
      | "trace";
    const existingPath = paths[binding.path] ?? {};
    paths[binding.path] = {
      ...existingPath,
      [methodKey]: op,
    };
  }

  const contentHash = computeContentHash({
    entry: ast.entryPath,
    files: ast.filesScanned,
    paths,
    schemas,
  });
  const docId = `api-${contentHash.slice("sha256:".length, "sha256:".length + 12)}`;

  const apiSpec = validateApiSpecIR({
    openapi: "3.0.3",
    info: {
      title: `Code Intelligence API: ${path.basename(ast.entryPath)}`,
      version: "1.0.0",
      description: `Generated by ApiForge read-code (${ast.lang}, files=${ast.filesScanned.length})`,
      "x-provenance": {
        artifactId: docId,
        sourcePath: ast.entryPath,
        contentHash,
        producer: "api-forge/openapi-fusion-engine",
        producedAt: new Date().toISOString(),
        pageOrLineRef: `files:${ast.filesScanned.length}`,
      },
    },
    paths,
    ...(Object.keys(schemas).length > 0 ? { components: { schemas } } : {}),
  });

  const mdLines: string[] = [
    `# ${apiSpec.info.title}`,
    "",
    `- Language: \`${ast.lang}\``,
    `- Files Scanned: ${ast.filesScanned.length}`,
    `- Graph Status: ${graph.degraded ? `degraded (${graph.degraded})` : "connected"}`,
    "",
  ];

  if (Object.keys(apiSpec.paths).length > 0) {
    mdLines.push("## HTTP Endpoints", "");
    for (const [urlPath, item] of Object.entries(apiSpec.paths)) {
      for (const m of [
        "get",
        "post",
        "put",
        "patch",
        "delete",
        "head",
        "options",
        "trace",
      ] as const) {
        const op = item[m];
        if (!op) continue;
        mdLines.push(`### ${m.toUpperCase()} ${urlPath}`, "");
        mdLines.push(`- OperationId: \`${op.operationId ?? "-"}\``);
        if (op["x-source-ref"]) mdLines.push(`- Source: \`${op["x-source-ref"]}\``);
        if (op.summary) mdLines.push(`- Summary: ${op.summary}`);
        if (op.description) mdLines.push(`- Description: ${op.description}`);
        if (op["x-callers"]?.length) {
          mdLines.push(`- Callers: ${op["x-callers"].join(", ")}`);
        }
        if (op["x-callees"]?.length) {
          mdLines.push(`- Callees: ${op["x-callees"].join(", ")}`);
        }
        mdLines.push("");
      }
    }
  }

  const fnSymbols = ast.symbols.filter(
    (s) => s.kind === "function" || s.kind === "method",
  );
  if (fnSymbols.length > 0) {
    mdLines.push("## Exported Functions & Methods", "");
    for (const fn of fnSymbols) {
      mdLines.push(`### \`${fn.signature}\``);
      mdLines.push(`- File: \`${fn.relativeFile}:L${fn.line}\`${fn.fromDts ? " (from `.d.ts`)" : ""}`);
      if (fn.tsdoc.description) mdLines.push(`- Doc: ${fn.tsdoc.description}`);
      mdLines.push("");
    }
  }

  if (Object.keys(schemas).length > 0) {
    mdLines.push("## Type Schemas", "");
    for (const [name, schema] of Object.entries(schemas)) {
      mdLines.push(`### ${name}`, "", "```json", JSON.stringify(schema, null, 2), "```", "");
    }
  }

  return {
    apiSpec,
    markdown: mdLines.join("\n"),
  };
}
