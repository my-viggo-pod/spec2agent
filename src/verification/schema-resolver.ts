import fs from "node:fs/promises";
import YAML from "yaml";
import { WireError } from "../core/exit-codes.js";
import { validateApiSpecIR, type ApiSpecIR } from "../ir/api-spec-ir.js";

const MAX_REF_DEPTH = 10;
const MAX_REF_NODES = 10_000;

/**
 * 读取并校验 OpenAPI 3.0.3 JSON/YAML 文件为 ApiSpecIR
 */
export async function loadApiSpecFile(filePath: string): Promise<ApiSpecIR> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (err) {
    throw new WireError(
      "INVALID_INPUT",
      `Cannot read OpenAPI file '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = raw.trimStart().startsWith("{") ? JSON.parse(raw) : YAML.parse(raw);
  } catch (err) {
    throw new WireError(
      "INVALID_INPUT",
      `Failed to parse OpenAPI file '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return validateApiSpecIR(parsed);
}

function lookupPointer(root: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  const parts = ref
    .slice(2)
    .split("/")
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: unknown = root;
  for (const part of parts) {
    if (!cur || typeof cur !== "object" || !Object.hasOwn(cur as Record<string, unknown>, part)) {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/**
 * 递归展开本地 #/components/... $ref（含环守卫与最大深度保护）
 */
export function resolveLocalSchema(
  node: unknown,
  rootSpec: ApiSpecIR,
  seen = new Set<string>(),
  depth = 0,
  budget: { remaining: number } = { remaining: MAX_REF_NODES },
): Record<string, unknown> {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    return {};
  }
  if (depth > MAX_REF_DEPTH || budget.remaining <= 0) {
    return { type: "object" };
  }
  budget.remaining -= 1;
  const obj = node as Record<string, unknown>;
  if (typeof obj.$ref === "string") {
    const ref = obj.$ref;
    if (seen.has(ref)) {
      return { type: "object", description: `Circular ref ${ref}` };
    }
    const target = lookupPointer(rootSpec as unknown as Record<string, unknown>, ref);
    if (!target || typeof target !== "object") {
      return { type: "object" };
    }
    const nextSeen = new Set(seen);
    nextSeen.add(ref);
    const resolved = resolveLocalSchema(target, rootSpec, nextSeen, depth + 1, budget);
    const { $ref: _ignored, ...rest } = obj;
    return { ...resolved, ...rest };
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "properties" && v && typeof v === "object" && !Array.isArray(v)) {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        props[pk] = resolveLocalSchema(pv, rootSpec, seen, depth + 1, budget);
      }
      out[k] = props;
    } else if (k === "items" && v && typeof v === "object") {
      out[k] = resolveLocalSchema(v, rootSpec, seen, depth + 1, budget);
    } else if ((k === "allOf" || k === "oneOf" || k === "anyOf") && Array.isArray(v)) {
      out[k] = v.map((entry) => resolveLocalSchema(entry, rootSpec, seen, depth + 1, budget));
    } else if (k === "additionalProperties" && v && typeof v === "object") {
      out[k] = resolveLocalSchema(v, rootSpec, seen, depth + 1, budget);
    } else {
      out[k] = v;
    }
  }

  // 合并 allOf 以便下游 schema-faker 与 jsonschema 稳定工作
  if (Array.isArray(out.allOf) && out.allOf.length > 0) {
    const mergedProps: Record<string, unknown> = {};
    const mergedReq = new Set<string>();
    for (const part of out.allOf as Array<Record<string, unknown>>) {
      if (part.properties && typeof part.properties === "object") {
        Object.assign(mergedProps, part.properties);
      }
      if (Array.isArray(part.required)) {
        for (const r of part.required) if (typeof r === "string") mergedReq.add(r);
      }
    }
    if (Object.keys(mergedProps).length > 0) {
      out.type = out.type ?? "object";
      out.properties = { ...mergedProps, ...(out.properties as Record<string, unknown> | undefined) };
      if (mergedReq.size > 0) out.required = [...mergedReq];
    }
    delete out.allOf;
  }

  return out;
}
