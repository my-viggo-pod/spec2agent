import path from "node:path";
import {
  validateApiSpecIR,
  type ApiSpecDriftItem,
  type ApiSpecIR,
  type ApiSpecOperation,
  type ApiSpecPathItem,
} from "../../ir/api-spec-ir.js";
import { computeContentHash } from "../../ir/hash.js";
import type {
  AstExtractionResult,
  AstParameter,
  AstSymbol,
  CodeDriftSummary,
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

const FRAMEWORK_CONTEXT_PARAM_NAMES = new Set([
  "req",
  "request",
  "res",
  "response",
  "reply",
  "next",
  "ctx",
  "c",
]);

interface NormalizedParameterEntry {
  readonly name: string;
  readonly in: string;
  readonly required: boolean;
  readonly schemaType?: string;
  readonly enumValues?: readonly string[];
}

/**
 * 规范化多框架路由路径为标准 OpenAPI `{param}` 形态：
 * - Express / Gin: `/orders/:id` -> `/orders/{id}`
 * - FastAPI / Starlette: `/orders/{id:int}` -> `/orders/{id}`
 * - 去除多余尾斜杠（根路径 `/` 保持不变）
 */
export function normalizeRoutePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/") return "/";
  const withLeadingSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const withoutTrailing =
    withLeadingSlash.length > 1 ? withLeadingSlash.replace(/\/+$/, "") : withLeadingSlash;
  return withoutTrailing
    .replace(/\{([A-Za-z0-9_]+):[^}]+\}/g, "{$1}")
    .replace(/\/:([A-Za-z0-9_]+)(?=\/|$)/g, "/{$1}");
}

function asRecord(val: unknown): Record<string, unknown> | undefined {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined;
}

function getSchemaType(schema: unknown): string | undefined {
  const rec = asRecord(schema);
  if (!rec) return undefined;
  if (typeof rec.type === "string") return rec.type;
  if (Array.isArray(rec.type)) return rec.type.map(String).sort().join("|");
  return undefined;
}

function getSchemaEnum(schema: unknown): readonly string[] | undefined {
  const rec = asRecord(schema);
  if (!rec || !Array.isArray(rec.enum) || rec.enum.length === 0) return undefined;
  return rec.enum.map((v) => String(v)).sort();
}

function extractParameterMap(op: ApiSpecOperation): Map<string, NormalizedParameterEntry> {
  const map = new Map<string, NormalizedParameterEntry>();
  for (const raw of op.parameters ?? []) {
    const rec = asRecord(raw);
    if (!rec || typeof rec.name !== "string" || rec.name.length === 0) continue;
    const loc = typeof rec.in === "string" ? rec.in : "query";
    const key = `${loc}:${rec.name}`;
    const schemaType = getSchemaType(rec.schema);
    const enumValues = getSchemaEnum(rec.schema);
    map.set(key, {
      name: rec.name,
      in: loc,
      required: Boolean(rec.required),
      ...(schemaType !== undefined ? { schemaType } : {}),
      ...(enumValues !== undefined ? { enumValues } : {}),
    });
  }
  return map;
}

function getRequestBodyRequired(op: ApiSpecOperation): boolean | undefined {
  const rec = asRecord(op.requestBody);
  if (!rec) return undefined;
  return typeof rec.required === "boolean" ? rec.required : false;
}

function getJsonBodySchema(op: ApiSpecOperation): Record<string, unknown> | undefined {
  const rb = asRecord(op.requestBody);
  const content = asRecord(rb?.content);
  const json = asRecord(content?.["application/json"]);
  return asRecord(json?.schema);
}

function getPrimary2xxResponse(
  op: ApiSpecOperation,
): { status: string; schema?: Record<string, unknown> } | undefined {
  const responses = asRecord(op.responses);
  if (!responses) return undefined;
  const preferred = ["200", "201", "202", "204"];
  const status =
    preferred.find((code) => responses[code] !== undefined) ??
    Object.keys(responses).find((code) => code.startsWith("2"));
  if (!status) return undefined;
  const respRec = asRecord(responses[status]);
  const content = asRecord(respRec?.content);
  const json = asRecord(content?.["application/json"]);
  const schema = asRecord(json?.schema);
  return { status, ...(schema ? { schema } : {}) };
}

/**
 * 对比文档与代码侧同一端点的参数、请求体属性及响应差异，输出带严重度的结构化漂移列表
 */
export function detectOperationDriftItems(
  docOp: ApiSpecOperation,
  codeOp: ApiSpecOperation,
): ApiSpecDriftItem[] {
  const items: ApiSpecDriftItem[] = [];
  const docParams = extractParameterMap(docOp);
  const codeParams = extractParameterMap(codeOp);

  for (const [key, dParam] of docParams) {
    const cParam = codeParams.get(key);
    if (!cParam) {
      items.push({
        kind: "param-missing-in-code",
        severity: dParam.required ? "breaking" : "warning",
        target: `${dParam.in}.${dParam.name}`,
        message: `Parameter '${dParam.name}' (${dParam.in}) in doc is missing from code`,
      });
    } else {
      if (dParam.required !== cParam.required) {
        items.push({
          kind: "param-required-mismatch",
          severity: cParam.required ? "breaking" : "warning",
          target: `${dParam.in}.${dParam.name}`,
          message: `Parameter '${dParam.name}' (${dParam.in}) required mismatch: doc=${String(dParam.required)}, code=${String(cParam.required)}`,
        });
      }
      if (dParam.schemaType && cParam.schemaType && dParam.schemaType !== cParam.schemaType) {
        items.push({
          kind: "param-type-mismatch",
          severity: "breaking",
          target: `${dParam.in}.${dParam.name}`,
          message: `Parameter '${dParam.name}' (${dParam.in}) type mismatch: doc=${dParam.schemaType}, code=${cParam.schemaType}`,
        });
      }
      if (
        dParam.enumValues &&
        cParam.enumValues &&
        dParam.enumValues.join(",") !== cParam.enumValues.join(",")
      ) {
        items.push({
          kind: "param-enum-mismatch",
          severity: "warning",
          target: `${dParam.in}.${dParam.name}`,
          message: `Parameter '${dParam.name}' (${dParam.in}) enum mismatch: doc=[${dParam.enumValues.join(",")}], code=[${cParam.enumValues.join(",")}]`,
        });
      }
    }
  }
  for (const [key, cParam] of codeParams) {
    if (!docParams.has(key)) {
      items.push({
        kind: "param-undocumented",
        severity: cParam.required ? "breaking" : "warning",
        target: `${cParam.in}.${cParam.name}`,
        message: `Parameter '${cParam.name}' (${cParam.in}) in code is undocumented`,
      });
    }
  }

  const docBodyReq = getRequestBodyRequired(docOp);
  const codeBodyReq = getRequestBodyRequired(codeOp);
  if (docBodyReq !== undefined && codeBodyReq === undefined) {
    items.push({
      kind: "body-missing-in-code",
      severity: "breaking",
      target: "requestBody",
      message: "requestBody defined in doc is missing from code",
    });
  } else if (docBodyReq === undefined && codeBodyReq !== undefined) {
    items.push({
      kind: "body-undocumented",
      severity: codeBodyReq ? "breaking" : "warning",
      target: "requestBody",
      message: "requestBody implemented in code is undocumented",
    });
  } else if (docBodyReq !== undefined && codeBodyReq !== undefined) {
    if (docBodyReq !== codeBodyReq) {
      items.push({
        kind: "body-required-mismatch",
        severity: codeBodyReq ? "breaking" : "warning",
        target: "requestBody",
        message: `requestBody required mismatch: doc=${String(docBodyReq)}, code=${String(codeBodyReq)}`,
      });
    }
    const docBodySchema = getJsonBodySchema(docOp);
    const codeBodySchema = getJsonBodySchema(codeOp);
    const docProps = asRecord(docBodySchema?.properties);
    const codeProps = asRecord(codeBodySchema?.properties);
    if (docProps && codeProps) {
      const docReqSet = new Set(
        Array.isArray(docBodySchema?.required) ? docBodySchema.required.map(String) : [],
      );
      const codeReqSet = new Set(
        Array.isArray(codeBodySchema?.required) ? codeBodySchema.required.map(String) : [],
      );
      for (const [propName, docPropSchema] of Object.entries(docProps)) {
        const codePropSchema = codeProps[propName];
        if (!codePropSchema) {
          items.push({
            kind: "body-prop-missing-in-code",
            severity: docReqSet.has(propName) ? "breaking" : "warning",
            target: `requestBody.${propName}`,
            message: `requestBody property '${propName}' in doc is missing from code`,
          });
          continue;
        }
        const dt = getSchemaType(docPropSchema);
        const ct = getSchemaType(codePropSchema);
        if (dt && ct && dt !== ct) {
          items.push({
            kind: "body-prop-type-mismatch",
            severity: "breaking",
            target: `requestBody.${propName}`,
            message: `requestBody property '${propName}' type mismatch: doc=${dt}, code=${ct}`,
          });
        }
        if (docReqSet.has(propName) !== codeReqSet.has(propName)) {
          items.push({
            kind: "body-prop-required-mismatch",
            severity: codeReqSet.has(propName) ? "breaking" : "warning",
            target: `requestBody.${propName}`,
            message: `requestBody property '${propName}' required mismatch: doc=${String(docReqSet.has(propName))}, code=${String(codeReqSet.has(propName))}`,
          });
        }
      }
      for (const propName of Object.keys(codeProps)) {
        if (!(propName in docProps)) {
          items.push({
            kind: "body-prop-undocumented",
            severity: codeReqSet.has(propName) ? "breaking" : "info",
            target: `requestBody.${propName}`,
            message: `requestBody property '${propName}' in code is undocumented`,
          });
        }
      }
    }
  }

  const docResp = getPrimary2xxResponse(docOp);
  const codeResp = getPrimary2xxResponse(codeOp);
  if (docResp?.schema && codeResp?.schema) {
    const dt = getSchemaType(docResp.schema);
    const ct = getSchemaType(codeResp.schema);
    if (dt && ct && dt !== ct) {
      items.push({
        kind: "response-type-mismatch",
        severity: "breaking",
        target: `responses.${docResp.status}`,
        message: `Response ${docResp.status} schema type mismatch: doc=${dt}, code=${ct}`,
      });
    }
  }

  return items;
}

/**
 * 对比文档与代码侧同一端点的参数、请求体与响应差异，输出可读差异列表
 */
export function detectOperationDrift(
  docOp: ApiSpecOperation,
  codeOp: ApiSpecOperation,
): string[] {
  return detectOperationDriftItems(docOp, codeOp).map((d) => d.message);
}

/**
 * 统计 ApiSpecIR 的融合来源分布与漂移计数
 */
export function summarizeApiSpecDrift(spec: ApiSpecIR): CodeDriftSummary {
  let total = 0;
  let docOnly = 0;
  let codeOnly = 0;
  let fused = 0;
  let unknown = 0;
  let withDrift = 0;
  for (const item of Object.values(spec.paths)) {
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!op) continue;
      total += 1;
      const src = op["x-spec2agent-source"];
      if (src === "doc-only") docOnly += 1;
      else if (src === "code-only") codeOnly += 1;
      else if (src === "fused") fused += 1;
      else unknown += 1;
      if ((op["x-spec2agent-drift"]?.length ?? 0) > 0) {
        withDrift += 1;
      }
    }
  }
  return { total, docOnly, codeOnly, fused, unknown, withDrift };
}

/**
 * 融合文档侧与代码侧 ApiSpecIR：
 * - 先对路由路径做跨框架归一化（`:id` / `{id:int}` / 尾斜杠 -> `{id}`）再匹配，避免假性漂移；
 * - 填充 `x-spec2agent-source` ("doc-only"|"code-only"|"fused")、`x-spec2agent-drift` 与 `x-spec2agent-drift-items`。
 */
export function fuseDocAndCodeSpecs(
  docSpec: ApiSpecIR | undefined,
  codeSpec: ApiSpecIR | undefined,
): ApiSpecIR {
  const baseInfo = docSpec?.info ?? codeSpec?.info ?? {
    title: "Spec2Agent Fused API",
    version: "1.0.0",
  };

  const docByNorm = new Map<string, { rawPath: string; item: ApiSpecPathItem }>();
  for (const [rawPath, item] of Object.entries(docSpec?.paths ?? {})) {
    docByNorm.set(normalizeRoutePath(rawPath), { rawPath, item });
  }
  const codeByNorm = new Map<string, { rawPath: string; item: ApiSpecPathItem }>();
  for (const [rawPath, item] of Object.entries(codeSpec?.paths ?? {})) {
    codeByNorm.set(normalizeRoutePath(rawPath), { rawPath, item });
  }

  const allNormPaths = new Set<string>([...docByNorm.keys(), ...codeByNorm.keys()]);
  const fusedPaths: Record<string, ApiSpecPathItem> = {};

  for (const normPath of allNormPaths) {
    const docEntry = docByNorm.get(normPath);
    const codeEntry = codeByNorm.get(normPath);
    const outputPath = docEntry ? normalizeRoutePath(docEntry.rawPath) : normPath;
    const docItem = docEntry?.item;
    const codeItem = codeEntry?.item;
    const mergedItem: Record<string, unknown> = {
      ...(codeItem ?? {}),
      ...(docItem ?? {}),
    };

    for (const method of HTTP_METHODS) {
      const docOp = docItem?.[method];
      const codeOp = codeItem?.[method];
      if (!docOp && !codeOp) continue;

      if (docOp && !codeOp) {
        const msg = "Endpoint documented but not found in code";
        const driftItems: ApiSpecDriftItem[] = [
          ...(docOp["x-spec2agent-drift-items"] ?? []),
          { kind: "endpoint-missing-in-code", severity: "warning", target: outputPath, message: msg },
        ];
        mergedItem[method] = {
          ...docOp,
          "x-spec2agent-source": "doc-only",
          "x-spec2agent-drift": [...(docOp["x-spec2agent-drift"] ?? []), msg],
          "x-spec2agent-drift-items": driftItems,
        } satisfies ApiSpecOperation;
      } else if (!docOp && codeOp) {
        const msg = "Endpoint implemented in code but missing from docs";
        const driftItems: ApiSpecDriftItem[] = [
          ...(codeOp["x-spec2agent-drift-items"] ?? []),
          { kind: "endpoint-undocumented", severity: "info", target: outputPath, message: msg },
        ];
        mergedItem[method] = {
          ...codeOp,
          "x-spec2agent-source": "code-only",
          "x-spec2agent-drift": [...(codeOp["x-spec2agent-drift"] ?? []), msg],
          "x-spec2agent-drift-items": driftItems,
        } satisfies ApiSpecOperation;
      } else if (docOp && codeOp) {
        const driftItems = detectOperationDriftItems(docOp, codeOp);
        const drifts = driftItems.map((d) => d.message);
        mergedItem[method] = {
          ...codeOp,
          ...docOp,
          ...(codeOp["x-callers"] ? { "x-callers": codeOp["x-callers"] } : {}),
          ...(codeOp["x-callees"] ? { "x-callees": codeOp["x-callees"] } : {}),
          ...(codeOp["x-source-ref"] ? { "x-source-ref": codeOp["x-source-ref"] } : {}),
          "x-spec2agent-source": "fused",
          ...(drifts.length > 0
            ? { "x-spec2agent-drift": drifts, "x-spec2agent-drift-items": driftItems }
            : {}),
        } satisfies ApiSpecOperation;
      }
    }

    fusedPaths[outputPath] = mergedItem as ApiSpecPathItem;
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

function isFrameworkContextParam(param: AstParameter, pathParamNames: ReadonlySet<string>): boolean {
  if (pathParamNames.has(param.name)) return false;
  if (!FRAMEWORK_CONTEXT_PARAM_NAMES.has(param.name.toLowerCase())) return false;
  const t = param.typeText.toLowerCase();
  const hasExplicitProps =
    asRecord(param.schema.properties) !== undefined &&
    Object.keys(asRecord(param.schema.properties) ?? {}).length > 0;
  if (hasExplicitProps && !/\b(request|response|nextfunction|context|fastif|express|koa|gin|echo)\b/.test(t)) {
    return false;
  }
  return (
    t === "" ||
    t === "any" ||
    t === "unknown" ||
    /\b(request|response|nextfunction|context|http\.responsewriter|\*http\.request|fastify|express|koa|gin\.context|echo\.context)\b/.test(
      t,
    )
  );
}

function buildOperationFromSymbol(
  binding: GraphRouteBinding,
  symbol: AstSymbol | undefined,
): ApiSpecOperation {
  const normalizedPath = normalizeRoutePath(binding.path);
  const pathParamNames = new Set<string>(
    [...normalizedPath.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]!),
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
        `${binding.method.toLowerCase()}_${normalizedPath.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "root"}`,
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
      "x-spec2agent-source": "code-only",
    };
  }

  const parameters: Array<Record<string, unknown>> = [];
  let requestBody: Record<string, unknown> | undefined;
  const isBodyMethod =
    binding.method === "POST" ||
    binding.method === "PUT" ||
    binding.method === "PATCH";

  for (const param of symbol.parameters ?? []) {
    if (isFrameworkContextParam(param, pathParamNames)) {
      continue;
    }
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
    "x-spec2agent-source": "code-only",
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
      description: `Generated by Spec2Agent read-code (${ast.lang}, files=${ast.filesScanned.length})`,
      "x-provenance": {
        artifactId: docId,
        sourcePath: ast.entryPath,
        contentHash,
        producer: "spec2agent/openapi-fusion-engine",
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
        if (op["x-spec2agent-source"]) mdLines.push(`- Source Kind: \`${op["x-spec2agent-source"]}\``);
        if (op["x-source-ref"]) mdLines.push(`- Source: \`${op["x-source-ref"]}\``);
        if (op.summary) mdLines.push(`- Summary: ${op.summary}`);
        if (op.description) mdLines.push(`- Description: ${op.description}`);
        if (op["x-callers"]?.length) {
          mdLines.push(`- Callers: ${op["x-callers"].join(", ")}`);
        }
        if (op["x-callees"]?.length) {
          mdLines.push(`- Callees: ${op["x-callees"].join(", ")}`);
        }
        if (op["x-spec2agent-drift"]?.length) {
          mdLines.push(`- Drift: ${op["x-spec2agent-drift"].join("; ")}`);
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
