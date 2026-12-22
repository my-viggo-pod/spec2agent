import { computeContentHash } from "../ir/hash.js";
import type { ApiSpecIR, ApiSpecOperation, ApiSpecPathItem } from "../ir/api-spec-ir.js";
import { LlmAdapterFacade } from "../llm/adapter-facade.js";
import { resolveLocalSchema } from "./schema-resolver.js";
import {
  DEFAULT_MOCK_SETS_PER_ENDPOINT,
  type EndpointMockSet,
  type MockBundle,
  type MockGenOptions,
  type MockGenStrategy,
  type MockScenario,
  type MockValueSource,
  type NormalizedParam,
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

interface SynthesizedValue {
  readonly value: unknown;
  readonly source: MockValueSource;
}

/**
 * 确定性本地 Schema 值合成器（严格优先级：example -> default -> schema-faker）
 */
export function synthesizeFromSchema(
  schema: Record<string, unknown>,
  fieldHint = "value",
  depth = 0,
): SynthesizedValue {
  if (depth > 8) return { value: {}, source: "schema_faker" };
  if (schema.example !== undefined) {
    return { value: schema.example, source: "example" };
  }
  if (schema.const !== undefined) {
    return { value: schema.const, source: "example" };
  }
  if (schema.default !== undefined) {
    return { value: schema.default, source: "default" };
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return { value: schema.enum[0], source: "schema_faker" };
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    const first = schema.oneOf.find((e) => e && typeof e === "object") as Record<string, unknown> | undefined;
    if (first) return synthesizeFromSchema(first, fieldHint, depth + 1);
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const first = schema.anyOf.find((e) => e && typeof e === "object") as Record<string, unknown> | undefined;
    if (first) return synthesizeFromSchema(first, fieldHint, depth + 1);
  }

  const type = typeof schema.type === "string"
    ? schema.type
    : schema.properties
      ? "object"
      : schema.items
        ? "array"
        : "object";

  switch (type) {
    case "string": {
      const format = typeof schema.format === "string" ? schema.format : "";
      if (format === "email") return { value: "demo@example.com", source: "schema_faker" };
      if (format === "uuid") return { value: "00000000-0000-4000-8000-000000000001", source: "schema_faker" };
      if (format === "date-time") return { value: "2026-01-01T00:00:00Z", source: "schema_faker" };
      if (format === "date") return { value: "2026-01-01", source: "schema_faker" };
      if (format === "uri" || format === "url") return { value: "https://example.com/resource", source: "schema_faker" };
      if (format === "ipv4") return { value: "127.0.0.1", source: "schema_faker" };
      const minLen =
        typeof schema.minLength === "number" && Number.isFinite(schema.minLength)
          ? Math.min(256, Math.max(1, Math.floor(schema.minLength)))
          : 0;
      const base = `sample_${fieldHint.replace(/[^a-zA-Z0-9_]/g, "_") || "str"}`;
      const val = minLen > base.length ? base.padEnd(minLen, "x") : base;
      const maxLen =
        typeof schema.maxLength === "number" && Number.isFinite(schema.maxLength) && schema.maxLength >= 0
          ? Math.floor(schema.maxLength)
          : undefined;
      return { value: maxLen !== undefined ? val.slice(0, maxLen) : val, source: "schema_faker" };
    }
    case "integer": {
      const min = typeof schema.minimum === "number" ? Math.ceil(schema.minimum) : 1;
      const max = typeof schema.maximum === "number" ? Math.floor(schema.maximum) : min + 10;
      return { value: Math.min(min, max), source: "schema_faker" };
    }
    case "number": {
      const min = typeof schema.minimum === "number" ? schema.minimum : 1.5;
      const max = typeof schema.maximum === "number" ? schema.maximum : min + 10;
      return { value: Math.min(min, max), source: "schema_faker" };
    }
    case "boolean":
      return { value: true, source: "schema_faker" };
    case "null":
      return { value: null, source: "schema_faker" };
    case "array": {
      const itemSchema = (schema.items as Record<string, unknown> | undefined) ?? { type: "string" };
      const item = synthesizeFromSchema(itemSchema, `${fieldHint}_item`, depth + 1);
      return { value: [item.value], source: item.source };
    }
    case "object":
    default: {
      const props =
        schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
          ? (schema.properties as Record<string, unknown>)
          : {};
      const out: Record<string, unknown> = {};
      let prioritySource: MockValueSource = "schema_faker";
      for (const [k, propSchema] of Object.entries(props)) {
        if (!propSchema || typeof propSchema !== "object" || Array.isArray(propSchema)) continue;
        const sub = synthesizeFromSchema(propSchema as Record<string, unknown>, k, depth + 1);
        out[k] = sub.value;
        if (sub.source === "example") prioritySource = "example";
        else if (sub.source === "default" && prioritySource === "schema_faker") prioritySource = "default";
      }
      return { value: out, source: prioritySource };
    }
  }
}

function extractExplicitMediaExample(media: Record<string, unknown> | undefined): unknown {
  if (!media) return undefined;
  if (media.example !== undefined) return media.example;
  if (media.examples && typeof media.examples === "object") {
    const first = Object.values(media.examples as Record<string, Record<string, unknown>>)[0];
    if (first && first.value !== undefined) return first.value;
  }
  return undefined;
}

function pickResponseEntry(
  responses: Record<string, unknown>,
  matcher: (code: string) => boolean,
  fallbackCode: number,
): { statusCode: number; media?: Record<string, unknown> } {
  for (const [code, rawResp] of Object.entries(responses)) {
    if (!matcher(code)) continue;
    const status = Number(code);
    if (!Number.isInteger(status)) continue;
    const resp = rawResp as { content?: Record<string, Record<string, unknown>> };
    const media = resp?.content?.["application/json"] ?? Object.values(resp?.content ?? {})[0];
    return { statusCode: status, ...(media ? { media } : {}) };
  }
  return { statusCode: fallbackCode };
}

function normalizeParameters(
  pathItem: ApiSpecPathItem,
  op: ApiSpecOperation,
  spec: ApiSpecIR,
): NormalizedParam[] {
  const merged = new Map<string, NormalizedParam>();
  const addList = (list: readonly unknown[] | undefined) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const resolved = resolveLocalSchema(raw, spec);
      const name = typeof resolved.name === "string" ? resolved.name : undefined;
      const loc = resolved.in as NormalizedParam["in"] | undefined;
      if (!name || !loc) continue;
      const schema = resolveLocalSchema(resolved.schema ?? { type: "string" }, spec);
      const example =
        resolved.example ??
        synthesizeFromSchema(schema, name).value;
      merged.set(`${loc}:${name}`, {
        name,
        in: loc,
        required: loc === "path" ? true : Boolean(resolved.required),
        schema,
        example,
        ...(typeof resolved.description === "string" ? { description: resolved.description } : {}),
      });
    }
  };
  addList(pathItem.parameters);
  addList(op.parameters);
  return [...merged.values()];
}

/**
 * 默认 Mock 生成策略（C12）：
 * 严格遵循 examples -> default -> completeOptional() -> schema-faker 优先级，每端点生成 3 套 Mock（200/4xx/5xx）
 */
export class DefaultMockGenStrategy implements MockGenStrategy {
  public readonly id = "default-mock-gen";

  public constructor(private readonly llm = new LlmAdapterFacade()) {}

  public async generate(spec: ApiSpecIR, options: MockGenOptions = {}): Promise<MockBundle> {
    const endpoints: EndpointMockSet[] = [];

    for (const [urlPath, pathItem] of Object.entries(spec.paths)) {
      for (const method of HTTP_METHODS) {
        const op = pathItem[method];
        if (!op) continue;
        const operationId =
          op.operationId ??
          `${method}_${urlPath.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "root"}`;
        const tag = Array.isArray(op.tags) && typeof op.tags[0] === "string" ? op.tags[0] : "default";
        const parameters = normalizeParameters(pathItem, op, spec);

        // 请求体 Schema 与样例
        let requestBodySchema: Record<string, unknown> | undefined;
        let requestExample: unknown;
        if (op.requestBody && typeof op.requestBody === "object") {
          const rb = op.requestBody as { content?: Record<string, Record<string, unknown>> };
          const media = rb.content?.["application/json"] ?? Object.values(rb.content ?? {})[0];
          if (media) {
            requestBodySchema = resolveLocalSchema(media.schema ?? { type: "object" }, spec);
            const explicitReq = extractExplicitMediaExample(media);
            requestExample =
              explicitReq !== undefined
                ? explicitReq
                : synthesizeFromSchema(requestBodySchema, "request").value;
          }
        }

        const responses = (op.responses ?? {}) as Record<string, unknown>;
        const okEntry = pickResponseEntry(responses, (c) => /^2\d\d$/.test(c), 200);
        const err4Entry = pickResponseEntry(responses, (c) => /^4\d\d$/.test(c), 400);
        const err5Entry = pickResponseEntry(responses, (c) => /^5\d\d$/.test(c), 500);

        const okSchema = okEntry.media?.schema
          ? resolveLocalSchema(okEntry.media.schema, spec)
          : { type: "object", properties: { ok: { type: "boolean" } } };

        const okScenario = await this.buildScenario(
          "200",
          okEntry.statusCode,
          okEntry.media,
          okSchema,
          operationId,
          options.enhance ?? false,
        );

        const err4Schema = err4Entry.media?.schema
          ? resolveLocalSchema(err4Entry.media.schema, spec)
          : {
              type: "object",
              properties: {
                error: { type: "string", example: "BAD_REQUEST" },
                message: { type: "string", example: `Invalid request for ${operationId}` },
              },
              required: ["error", "message"],
            };
        const err4Scenario = await this.buildScenario(
          "4xx",
          err4Entry.statusCode,
          err4Entry.media,
          err4Schema,
          `${operationId}_4xx`,
          false,
        );

        const err5Schema = err5Entry.media?.schema
          ? resolveLocalSchema(err5Entry.media.schema, spec)
          : {
              type: "object",
              properties: {
                error: { type: "string", example: "INTERNAL_ERROR" },
                message: { type: "string", example: `Simulated upstream failure for ${operationId}` },
              },
              required: ["error", "message"],
            };
        const err5Scenario = await this.buildScenario(
          "5xx",
          err5Entry.statusCode,
          err5Entry.media,
          err5Schema,
          `${operationId}_5xx`,
          false,
        );

        endpoints.push({
          method: method.toUpperCase(),
          path: urlPath,
          operationId,
          tag,
          ...(op.summary ? { summary: op.summary } : {}),
          ...(op.description ? { description: op.description } : {}),
          parameters,
          ...(requestBodySchema ? { requestBodySchema } : {}),
          ...(requestExample !== undefined ? { requestExample } : {}),
          scenarios: [okScenario, err4Scenario, err5Scenario],
        });
      }
    }

    const contentHash = computeContentHash(endpoints);
    return {
      schemaVersion: "1.0",
      apiTitle: spec.info.title,
      apiVersion: spec.info.version,
      endpointCount: endpoints.length,
      mockSetsPerEndpoint: DEFAULT_MOCK_SETS_PER_ENDPOINT,
      endpoints,
      contentHash,
    };
  }

  private async buildScenario(
    kind: MockScenario["kind"],
    statusCode: number,
    media: Record<string, unknown> | undefined,
    schema: Record<string, unknown>,
    hint: string,
    allowLlm: boolean,
  ): Promise<MockScenario> {
    const explicit = extractExplicitMediaExample(media);
    if (explicit !== undefined) {
      return {
        kind,
        statusCode,
        contentType: "application/json",
        body: explicit,
        source: "example",
        responseSchema: schema,
      };
    }

    if (schema.example !== undefined) {
      return {
        kind,
        statusCode,
        contentType: "application/json",
        body: schema.example,
        source: "example",
        responseSchema: schema,
      };
    }

    if (schema.default !== undefined) {
      return {
        kind,
        statusCode,
        contentType: "application/json",
        body: schema.default,
        source: "default",
        responseSchema: schema,
      };
    }

    if (allowLlm) {
      const opt = await this.llm.completeOptional({
        prompt: `Return valid JSON matching this JSON Schema for ${hint}:\n${JSON.stringify(schema)}`,
        maxTokens: 256,
      });
      if (!opt.skipped) {
        try {
          const parsed = JSON.parse(opt.result.text);
          return {
            kind,
            statusCode,
            contentType: "application/json",
            body: parsed,
            source: "llm_optional",
            responseSchema: schema,
          };
        } catch {
          // LLM 输出非合法 JSON 时安全回退至确定性 schema-faker
        }
      }
    }

    const synthesized = synthesizeFromSchema(schema, hint);
    return {
      kind,
      statusCode,
      contentType: "application/json",
      body: synthesized.value,
      source: synthesized.source,
      responseSchema: schema,
    };
  }
}
