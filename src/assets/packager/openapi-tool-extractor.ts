import type {
  ApiSpecIR,
  ApiSpecOperation,
  ApiSpecPathItem,
} from "../../ir/api-spec-ir.js";
import { normalizeToolName } from "./tool-name-normalizer.js";
import type { PackagedToolParameter, PackagedToolSpec } from "./types.js";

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 解析本地 JSON Pointer (`#/components/...`)，含循环引用与最大深度守卫
 */
export function resolveLocalRef(
  value: unknown,
  spec: ApiSpecIR,
  visited = new Set<string>(),
  depth = 0,
): unknown {
  if (depth > 8 || value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveLocalRef(item, spec, visited, depth + 1));
  }
  if (!isRecord(value)) {
    return value;
  }

  if (typeof value.$ref === "string" && value.$ref.startsWith("#/")) {
    const refStr = value.$ref;
    if (visited.has(refStr)) {
      // 保留环边界提示而非无限递归
      return {
        type: "object",
        description: `Recursive reference to ${refStr}`,
      };
    }
    const pointerParts = refStr
      .slice(2)
      .split("/")
      .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
    let target: unknown = spec;
    for (const seg of pointerParts) {
      if (isRecord(target) && Object.hasOwn(target, seg)) {
        target = target[seg];
      } else {
        target = undefined;
        break;
      }
    }
    if (target !== undefined) {
      const nextVisited = new Set(visited);
      nextVisited.add(refStr);
      return resolveLocalRef(target, spec, nextVisited, depth + 1);
    }
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = resolveLocalRef(v, spec, visited, depth + 1);
  }
  return out;
}

function mergeParameters(
  pathItemParams: readonly unknown[] | undefined,
  opParams: readonly unknown[] | undefined,
  spec: ApiSpecIR,
): Array<{
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required: boolean;
  schema: Record<string, unknown>;
  description?: string;
}> {
  const merged = new Map<
    string,
    {
      name: string;
      in: "path" | "query" | "header" | "cookie";
      required: boolean;
      schema: Record<string, unknown>;
      description?: string;
    }
  >();

  for (const rawParam of [...(pathItemParams ?? []), ...(opParams ?? [])]) {
    const resolved = resolveLocalRef(rawParam, spec);
    if (!isRecord(resolved) || typeof resolved.name !== "string") continue;
    const loc = resolved.in;
    if (loc !== "path" && loc !== "query" && loc !== "header" && loc !== "cookie") {
      continue;
    }
    const schemaRaw = resolveLocalRef(resolved.schema ?? { type: "string" }, spec);
    const schema = isRecord(schemaRaw) ? schemaRaw : { type: "string" };
    merged.set(`${loc}:${resolved.name}`, {
      name: resolved.name,
      in: loc,
      required: loc === "path" ? true : Boolean(resolved.required),
      schema,
      ...(typeof resolved.description === "string"
        ? { description: resolved.description }
        : {}),
    });
  }

  return [...merged.values()];
}

/**
 * 遍历 ApiSpecIR.paths 抽取全部可执行 MCP Tool 规格与合并后的 inputSchema
 */
export function extractToolsFromApiSpec(spec: ApiSpecIR): PackagedToolSpec[] {
  const usedNames = new Set<string>();
  const tools: PackagedToolSpec[] = [];

  for (const [apiPath, pathItemRaw] of Object.entries(spec.paths)) {
    const pathItem = pathItemRaw as ApiSpecPathItem;
    for (const methodLower of HTTP_METHODS) {
      const op: ApiSpecOperation | undefined = pathItem[methodLower];
      if (!op) continue;

      const methodUpper = methodLower.toUpperCase() as PackagedToolSpec["method"];
      const rawName =
        op.operationId ??
        `${methodLower}_${apiPath.replace(/[^a-zA-Z0-9]+/g, "_")}`;
      const toolName = normalizeToolName({
        rawName,
        httpMethod: methodUpper,
        usedNames,
      });

      const mergedParams = mergeParameters(pathItem.parameters, op.parameters, spec);
      const properties: Record<string, Record<string, unknown>> = {};
      const required: string[] = [];
      const toolParameters: PackagedToolParameter[] = [];

      for (const p of mergedParams) {
        properties[p.name] = {
          ...p.schema,
          ...(p.description ? { description: p.description } : {}),
        };
        if (p.required) required.push(p.name);
        toolParameters.push({
          name: p.name,
          location: p.in,
          required: p.required,
          schema: p.schema,
          ...(p.description ? { description: p.description } : {}),
        });
      }

      if (op.requestBody !== undefined) {
        const bodyResolved = resolveLocalRef(op.requestBody, spec);
        if (isRecord(bodyResolved) && isRecord(bodyResolved.content)) {
          const jsonMedia =
            bodyResolved.content["application/json"] ??
            Object.values(bodyResolved.content)[0];
          const bodySchemaRaw =
            isRecord(jsonMedia) && jsonMedia.schema !== undefined
              ? resolveLocalRef(jsonMedia.schema, spec)
              : { type: "object" };
          const bodySchema = isRecord(bodySchemaRaw)
            ? bodySchemaRaw
            : { type: "object" };
          const bodyRequired = Boolean(bodyResolved.required);

          // 若无命名冲突直接展开顶层对象属性并保留 body 映射，或挂载为 body 参数
          properties.body = bodySchema;
          if (bodyRequired) required.push("body");
          toolParameters.push({
            name: "body",
            location: "body",
            required: bodyRequired,
            schema: bodySchema,
            ...(typeof bodyResolved.description === "string"
              ? { description: bodyResolved.description }
              : {}),
          });
        }
      }

      const desc =
        [op.summary, op.description].filter(Boolean).join(" — ") ||
        `${methodUpper} ${apiPath}`;

      tools.push({
        name: toolName,
        method: methodUpper,
        path: apiPath,
        ...(op.operationId ? { operationId: op.operationId } : {}),
        description: desc,
        inputSchema: {
          type: "object",
          properties,
          required,
          additionalProperties: false,
        },
        parameters: toolParameters,
        ...(op["x-source-ref"] ? { sourceRef: op["x-source-ref"] } : {}),
        ...(op["x-callers"] ? { callers: op["x-callers"] } : {}),
        ...(op["x-callees"] ? { callees: op["x-callees"] } : {}),
      });
    }
  }

  return tools;
}
