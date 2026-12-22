import type { ApiSpecIR } from "../ir/api-spec-ir.js";
import { computeContentHash } from "../ir/hash.js";
import { DefaultMockGenStrategy } from "./mock-generator.js";
import type {
  EndpointMockSet,
  MockBundle,
  MockGenOptions,
  MockGenStrategy,
  MockScenario,
} from "./types.js";

const STRICT_PRESERVED_STRING_FORMATS = new Set([
  "uuid",
  "ipv4",
  "ipv6",
  "hostname",
  "byte",
  "binary",
  "password",
]);

function fitsStringConstraints(candidate: string, schema: Record<string, unknown>): boolean {
  const minLen = typeof schema.minLength === "number" ? schema.minLength : undefined;
  const maxLen = typeof schema.maxLength === "number" ? schema.maxLength : undefined;
  if (minLen !== undefined && candidate.length < minLen) return false;
  if (maxLen !== undefined && candidate.length > maxLen) return false;
  if (typeof schema.pattern === "string" && schema.pattern.length > 0) {
    try {
      if (!new RegExp(schema.pattern).test(candidate)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function isTimestampFieldName(fieldName: string): boolean {
  const key = fieldName.toLowerCase();
  if (key.includes("time") || key.includes("timestamp")) return true;
  return /(?:^|_)at$|[a-z]At$/.test(fieldName);
}

function isIdentifierFieldName(fieldName: string): boolean {
  return /^(?:id|[a-z0-9_]+_id|[a-z][a-zA-Z0-9]*Id)$/.test(fieldName);
}

function synthesizeSemanticLeaf(
  fieldName: string,
  schema: Record<string, unknown>,
  fallback: unknown,
): unknown {
  if (schema.example !== undefined || schema.const !== undefined || schema.default !== undefined) {
    return fallback;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return fallback;
  }
  const key = fieldName.toLowerCase();
  const type = typeof schema.type === "string" ? schema.type : typeof fallback;

  if (type === "string") {
    const format = typeof schema.format === "string" ? schema.format.toLowerCase() : undefined;
    if (format && STRICT_PRESERVED_STRING_FORMATS.has(format)) {
      return fallback;
    }
    let candidate: string | undefined;
    if (format === "email" || key.includes("email")) candidate = "ops-billing@acme-corp.example";
    else if (key.includes("phone") || key.includes("mobile")) candidate = "+1-415-555-0192";
    else if (key.includes("currency")) candidate = "USD";
    else if (key.includes("country")) candidate = "US";
    else if (key.includes("locale") || key.includes("lang")) candidate = "zh-CN";
    else if (key.includes("status") || key.includes("state")) candidate = "active";
    else if (format === "uri" || format === "url" || key.includes("url") || key.includes("uri") || key.includes("link")) {
      candidate = "https://api.acme-corp.example/v1/resources/res_001";
    } else if (format === "date-time" || isTimestampFieldName(fieldName)) {
      candidate = "2026-12-18T00:00:00Z";
    } else if (format === "date" || key.includes("date")) {
      candidate = "2026-12-18";
    } else if (isIdentifierFieldName(fieldName)) {
      const prefix = key.replace(/_?id$/, "") || "res";
      candidate = `${prefix}_20261218_0001`;
    } else if (key.includes("name") || key.includes("title")) {
      candidate = "Acme Enterprise Plan";
    }
    if (candidate !== undefined && fitsStringConstraints(candidate, schema)) {
      return candidate;
    }
    return fallback;
  }

  if (type === "number" || type === "integer") {
    const min = typeof schema.minimum === "number" ? schema.minimum : undefined;
    const max = typeof schema.maximum === "number" ? schema.maximum : undefined;
    let val: number | undefined;
    if (key.includes("amount") || key.includes("price") || key.includes("total")) {
      val = type === "integer" ? 19900 : 199.95;
    } else if (key.includes("count") || key.includes("limit") || key.includes("size")) {
      val = 20;
    } else if (key.includes("port")) {
      val = 4000;
    }
    if (val !== undefined) {
      if (min !== undefined && val < min) val = min;
      if (max !== undefined && val > max) val = max;
      return type === "integer" ? Math.round(val) : val;
    }
  }

  return fallback;
}

function unwrapUnionSchema(
  schema: Record<string, unknown>,
  value: unknown,
): Record<string, unknown> {
  const branches = (
    Array.isArray(schema.oneOf)
      ? schema.oneOf
      : Array.isArray(schema.anyOf)
        ? schema.anyOf
        : undefined
  ) as Array<Record<string, unknown>> | undefined;
  if (!branches || branches.length === 0) return schema;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const match = branches.find(
      (b) => b && typeof b === "object" && (b.type === "object" || b.properties !== undefined),
    );
    if (match) return match;
  }
  return branches[0] ?? schema;
}

function enrichBodySemantically(
  value: unknown,
  schema: Record<string, unknown> | undefined,
  fieldHint = "root",
  depth = 0,
): unknown {
  if (depth > 8 || !schema) return value;
  const effectiveSchema = unwrapUnionSchema(schema, value);
  if (
    effectiveSchema.example !== undefined ||
    effectiveSchema.const !== undefined ||
    effectiveSchema.default !== undefined
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    const itemSchema = (effectiveSchema.items as Record<string, unknown> | undefined) ?? undefined;
    return value.map((item) => enrichBodySemantically(item, itemSchema, fieldHint, depth + 1));
  }
  if (value && typeof value === "object") {
    const props =
      effectiveSchema.properties &&
      typeof effectiveSchema.properties === "object" &&
      !Array.isArray(effectiveSchema.properties)
        ? (effectiveSchema.properties as Record<string, Record<string, unknown>>)
        : {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const propSchema = props[k];
      if (v && typeof v === "object") {
        out[k] = enrichBodySemantically(v, propSchema, k, depth + 1);
      } else {
        out[k] = propSchema ? synthesizeSemanticLeaf(k, propSchema, v) : v;
      }
    }
    return out;
  }
  return synthesizeSemanticLeaf(fieldHint, effectiveSchema, value);
}

function hasExplicitMediaExample(media: Record<string, unknown> | undefined): boolean {
  if (!media) return false;
  if (media.example !== undefined) return true;
  if (media.examples && typeof media.examples === "object") {
    for (const entry of Object.values(media.examples as Record<string, unknown>)) {
      if (entry && typeof entry === "object" && "value" in (entry as Record<string, unknown>)) {
        return true;
      }
    }
  }
  return false;
}

function pickJsonMedia(content: unknown): Record<string, unknown> | undefined {
  if (!content || typeof content !== "object") return undefined;
  const map = content as Record<string, unknown>;
  const direct = map["application/json"] ?? map["application/problem+json"];
  if (direct && typeof direct === "object") return direct as Record<string, unknown>;
  const first = Object.values(map)[0];
  return first && typeof first === "object" ? (first as Record<string, unknown>) : undefined;
}

/**
 * O05 C1 非默认 MockGenStrategy 扩展实现：
 * 业务语义 Mock 生成策略 —— 保持 examples -> default -> schema 优先级与 3 套(200/4xx/5xx)契约不变，
 * 对未显式提供 example 的字段按业务语义生成拟真且确定性的业务数据
 */
export class SemanticBusinessMockGenStrategy implements MockGenStrategy {
  public readonly id = "semantic-business-mock";
  private readonly base = new DefaultMockGenStrategy();

  public async generate(spec: ApiSpecIR, options: MockGenOptions = {}): Promise<MockBundle> {
    const rawBundle = await this.base.generate(spec, options);
    const endpoints: EndpointMockSet[] = rawBundle.endpoints.map((ep) => {
      const pathItem = spec.paths[ep.path] as Record<string, unknown> | undefined;
      const op = pathItem?.[ep.method.toLowerCase()] as Record<string, unknown> | undefined;
      const responses = op?.responses as Record<string, Record<string, unknown>> | undefined;
      const reqMedia = pickJsonMedia(
        (op?.requestBody as Record<string, unknown> | undefined)?.content,
      );
      const reqHasExplicit = hasExplicitMediaExample(reqMedia);

      const scenarios: MockScenario[] = ep.scenarios.map((sc) => {
        if (sc.kind !== "200" || sc.source === "llm_optional") {
          return sc;
        }
        const respObj = responses?.[String(sc.statusCode)] ?? responses?.["200"] ?? responses?.["201"];
        const respMedia = pickJsonMedia(respObj?.content);
        if (hasExplicitMediaExample(respMedia)) {
          return sc;
        }
        const enriched = enrichBodySemantically(sc.body, sc.responseSchema, ep.operationId);
        return {
          ...sc,
          body: enriched,
        };
      });
      return {
        ...ep,
        ...(ep.requestExample !== undefined && ep.requestBodySchema && !reqHasExplicit
          ? {
              requestExample: enrichBodySemantically(
                ep.requestExample,
                ep.requestBodySchema,
                "request",
              ),
            }
          : {}),
        scenarios,
      };
    });

    return {
      ...rawBundle,
      endpoints,
      contentHash: computeContentHash(endpoints),
    };
  }
}
