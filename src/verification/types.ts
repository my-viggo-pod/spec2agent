import type { ApiSpecIR } from "../ir/api-spec-ir.js";

export const DEFAULT_MOCK_SETS_PER_ENDPOINT = 3; // eval.mock_sets_per_endpoint
export const DEFAULT_PREVIEW_SERVE_PORT = 4000; // preview.serve_port
export const DEFAULT_PREVIEW_BASE_URL = `http://127.0.0.1:${DEFAULT_PREVIEW_SERVE_PORT}`;
export const DEFAULT_GATE_SMOKE_RETRIES = 2; // eval.gate_smoke_retries

export type MockScenarioKind = "200" | "4xx" | "5xx";
export type MockValueSource = "example" | "default" | "llm_optional" | "schema_faker";

export interface MockScenario {
  readonly kind: MockScenarioKind;
  readonly statusCode: number;
  readonly contentType: string;
  readonly body: unknown;
  readonly source: MockValueSource;
  readonly responseSchema?: Record<string, unknown>;
}

export interface EndpointMockSet {
  readonly method: string;
  readonly path: string;
  readonly operationId: string;
  readonly tag: string;
  readonly summary?: string;
  readonly description?: string;
  readonly parameters: readonly NormalizedParam[];
  readonly requestBodySchema?: Record<string, unknown>;
  readonly requestExample?: unknown;
  readonly scenarios: readonly MockScenario[];
}

export interface NormalizedParam {
  readonly name: string;
  readonly in: "path" | "query" | "header" | "cookie";
  readonly required: boolean;
  readonly schema: Record<string, unknown>;
  readonly example?: unknown;
  readonly description?: string;
}

export interface MockBundle {
  readonly schemaVersion: "1.0";
  readonly apiTitle: string;
  readonly apiVersion: string;
  readonly endpointCount: number;
  readonly mockSetsPerEndpoint: number;
  readonly endpoints: readonly EndpointMockSet[];
  readonly contentHash: string;
}

export interface MockGenOptions {
  /** 是否尝试通过 completeOptional() 语义补全（无 LLM Key 静默跳过） */
  readonly enhance?: boolean;
}

/**
 * 阶段五 Mock 生成策略接口（C12 就地冻结）
 */
export interface MockGenStrategy {
  readonly id: string;
  generate(spec: ApiSpecIR, options?: MockGenOptions): Promise<MockBundle>;
}

export type EvalTarget = "mock" | "live";
export type GateMode = "off" | "smoke";

export interface PreviewCategoryMap {
  /** tag 或 operationId 到分组 slug 的映射 */
  readonly groups?: Readonly<Record<string, { readonly title?: string; readonly items?: readonly string[] }>>;
  readonly mapping?: Readonly<Record<string, string>>;
}

export interface PreviewBuildResult {
  readonly html: string;
  readonly groupCount: number;
  readonly endpointCount: number;
  readonly groups: ReadonlyArray<{ readonly slug: string; readonly title: string; readonly count: number }>;
  readonly assertionsPassed: boolean;
  readonly contentHash: string;
}

export interface EvalGenerateResult {
  readonly outputDir: string;
  readonly target: EvalTarget;
  readonly baseUrl?: string;
  readonly files: readonly string[];
  readonly endpointCount: number;
  readonly testCaseCount: number;
}

export interface SmokeAttempt {
  readonly attempt: number;
  readonly exitCode: number;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly failures: readonly string[];
}

export interface SmokeReport {
  readonly stages: readonly ("ingest" | "analyze" | "smoke")[];
  readonly target: EvalTarget;
  readonly baseUrl: string;
  readonly gateMode: GateMode;
  readonly maxRetries: number;
  readonly attempts: readonly SmokeAttempt[];
  readonly passed: boolean;
  readonly blocked: boolean;
}
