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

const HTTP_METHODS = [
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
  "trace",
] as const;

type HttpMethodKey = (typeof HTTP_METHODS)[number];

interface NormalizedParameterEntry {
  readonly name: string;
  readonly in: string;
  readonly required: boolean;
}

function extractParameterMap(op: ApiSpecOperation): Map<string, NormalizedParameterEntry> {
  const map = new Map<string, NormalizedParameterEntry>();
  for (const raw of op.parameters ?? []) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    if (typeof rec.name !== "string" || rec.name.length === 0) continue;
    const loc = typeof rec.in === "string" ? rec.in : "query";
    const key = `${loc}:${rec.name}`;
    map.set(key, {
      name: rec.name,
      in: loc,
      required: Boolean(rec.required),
    });
  }
  return map;
}

function getRequestBodyRequired(op: ApiSpecOperation): boolean | undefined {
  if (!op.requestBody || typeof op.requestBody !== "object" || Array.isArray(op.requestBody)) {
    return undefined;
  }
  const rec = op.requestBody as Record<string, unknown>;
  return typeof rec.required === "boolean" ? rec.required : false;
}

/**
 * 对比文档与代码侧同一端点的参数与请求体必填项差异，输出可读差异列表
 */
export function detectOperationDrift(
  docOp: ApiSpecOperation,
  codeOp: ApiSpecOperation,
): string[] {
  const drifts: string[] = [];
  const docParams = extractParameterMap(docOp);
  const codeParams = extractParameterMap(codeOp);

  for (const [key, dParam] of docParams) {
    const cParam = codeParams.get(key);
    if (!cParam) {
      drifts.push(`Parameter '${dParam.name}' (${dParam.in}) in doc is missing from code`);
    } else if (dParam.required !== cParam.required) {
      drifts.push(
        `Parameter '${dParam.name}' (${dParam.in}) required mismatch: doc=${String(dParam.required)}, code=${String(cParam.required)}`,
      );
    }
  }
  for (const [key, cParam] of codeParams) {
    if (!docParams.has(key)) {
      drifts.push(`Parameter '${cParam.name}' (${cParam.in}) in code is undocumented`);
    }
  }

  const docBodyReq = getRequestBodyRequired(docOp);
  const codeBodyReq = getRequestBodyRequired(codeOp);
  if (docBodyReq !== undefined && codeBodyReq === undefined) {
    drifts.push("requestBody defined in doc is missing from code");
  } else if (docBodyReq === undefined && codeBodyReq !== undefined) {
    drifts.push("requestBody implemented in code is undocumented");
  } else if (docBodyReq !== undefined && codeBodyReq !== undefined && docBodyReq !== codeBodyReq) {
    drifts.push(
      `requestBody required mismatch: doc=${String(docBodyReq)}, code=${String(codeBodyReq)}`,
    );
  }

  return drifts;
}

/**
 * 融合文档侧与代码侧 ApiSpecIR：填充 x-apiforge-source ("doc-only"|"code-only"|"fused") 与 x-apiforge-drift
 */
export function fuseDocAndCodeSpecs(
  docSpec: ApiSpecIR | undefined,
  codeSpec: ApiSpecIR | undefined,
): ApiSpecIR {
  const baseInfo = docSpec?.info ?? codeSpec?.info ?? {
    title: "ApiForge Fused API",
    version: "1.0.0",
  };
  const allPaths = new Set<string>([
    ...Object.keys(docSpec?.paths ?? {}),
    ...Object.keys(codeSpec?.paths ?? {}),
  ]);
  const fusedPaths: Record<string, ApiSpecPathItem> = {};

  for (const urlPath of allPaths) {
    const docItem = docSpec?.paths[urlPath];
    const codeItem = codeSpec?.paths[urlPath];
    const mergedItem: Record<string, unknown> = {
      ...(codeItem ?? {}),
      ...(docItem ?? {}),
    };

    for (const method of HTTP_METHODS) {
      const docOp = docItem?.[method];
      const codeOp = codeItem?.[method];
      if (!docOp && !codeOp) continue;

      if (docOp && !codeOp) {
        mergedItem[method] = {
          ...docOp,
          "x-apiforge-source": "doc-only",
          "x-apiforge-drift": [
            ...(docOp["x-apiforge-drift"] ?? []),
            "Endpoint documented but not found in code",
          ],
        } satisfies ApiSpecOperation;
      } else if (!docOp && codeOp) {
        mergedItem[method] = {
          ...codeOp,
          "x-apiforge-source": "code-only",
          "x-apiforge-drift": [
            ...(codeOp["x-apiforge-drift"] ?? []),
            "Endpoint implemented in code but missing from docs",
          ],
        } satisfies ApiSpecOperation;
      } else if (docOp && codeOp) {
        const drifts = detectOperationDrift(docOp, codeOp);
        mergedItem[method] = {
          ...codeOp,
          ...docOp,
          ...(codeOp["x-callers"] ? { "x-callers": codeOp["x-callers"] } : {}),
          ...(codeOp["x-callees"] ? { "x-callees": codeOp["x-callees"] } : {}),
          ...(codeOp["x-source-ref"] ? { "x-source-ref": codeOp["x-source-ref"] } : {}),
          "x-apiforge-source": "fused",
          ...(drifts.length > 0 ? { "x-apiforge-drift": drifts } : {}),
        } satisfies ApiSpecOperation;
      }
    }

    fusedPaths[urlPath] = mergedItem as ApiSpecPathItem;
  }

  const mergedSchemas = {
    ...((codeSpec?.components?.schemas as Record<string, unknown> | undefined) ?? {}),
    ...((docSpec?.components?.schemas as Record<string, unknown> | undefined) ?? {}),
  };

  return validateApiSpecIR({
    openapi: "3.0.3",
    info: baseInfo,
    paths: fusedPaths,
    ...(docSpec?.servers ?? codeSpec?.servers
      ? { servers: docSpec?.servers ?? codeSpec?.servers }
      : {}),
    ...(Object.keys(mergedSchemas).length > 0
      ? {
          components: {
            ...(codeSpec?.components ?? {}),
            ...(docSpec?.components ?? {}),
            schemas: mergedSchemas,
          },
        }
      : {}),
  });
}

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
      "x-apiforge-source": "code-only",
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
    "x-apiforge-source": "code-only",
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
    const methodKey = binding.method.toLowerCase() as HttpMethodKey;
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
      for (const m of HTTP_METHODS) {
        const op = item[m];
        if (!op) continue;
        mdLines.push(`### ${m.toUpperCase()} ${urlPath}`, "");
        mdLines.push(`- OperationId: \`${op.operationId ?? "-"}\``);
        if (op["x-apiforge-source"]) mdLines.push(`- Source Kind: \`${op["x-apiforge-source"]}\``);
        if (op["x-source-ref"]) mdLines.push(`- Source: \`${op["x-source-ref"]}\``);
        if (op.summary) mdLines.push(`- Summary: ${op.summary}`);
        if (op.description) mdLines.push(`- Description: ${op.description}`);
        if (op["x-callers"]?.length) {
          mdLines.push(`- Callers: ${op["x-callers"].join(", ")}`);
        }
        if (op["x-callees"]?.length) {
          mdLines.push(`- Callees: ${op["x-callees"].join(", ")}`);
        }
        if (op["x-apiforge-drift"]?.length) {
          mdLines.push(`- Drift: ${op["x-apiforge-drift"].join("; ")}`);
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
