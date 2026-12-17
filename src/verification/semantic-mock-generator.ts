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
    if (key.includes("email")) return "ops-billing@acme-corp.example";
    if (key.includes("phone") || key.includes("mobile")) return "+1-415-555-0192";
    if (key.includes("currency")) return "USD";
    if (key.includes("country")) return "US";
    if (key.includes("locale") || key.includes("lang")) return "zh-CN";
    if (key.includes("status") || key.includes("state")) return "active";
    if (key.includes("url") || key.includes("uri") || key.includes("link")) {
      return "https://api.acme-corp.example/v1/resources/res_001";
    }
    if (key.endsWith("at") || key.includes("time") || key.includes("timestamp")) {
      return "2026-12-18T00:00:00Z";
    }
    if (key.includes("date")) return "2026-12-18";
    if (key === "id" || key.endsWith("id")) {
      const prefix = key.replace(/_?id$/, "") || "res";
      return `${prefix}_20261218_0001`;
    }
    if (key.includes("name") || key.includes("title")) return "Acme Enterprise Plan";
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

function enrichBodySemantically(
  value: unknown,
  schema: Record<string, unknown> | undefined,
  fieldHint = "root",
  depth = 0,
): unknown {
  if (depth > 8 || !schema) return value;
  if (schema.example !== undefined || schema.const !== undefined || schema.default !== undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    const itemSchema = (schema.items as Record<string, unknown> | undefined) ?? undefined;
    return value.map((item) => enrichBodySemantically(item, itemSchema, fieldHint, depth + 1));
  }
  if (value && typeof value === "object") {
    const props =
      schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
        ? (schema.properties as Record<string, Record<string, unknown>>)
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
  return synthesizeSemanticLeaf(fieldHint, schema, value);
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
      const scenarios: MockScenario[] = ep.scenarios.map((sc) => {
        if (sc.kind !== "200") {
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
        ...(ep.requestExample !== undefined && ep.requestBodySchema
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
