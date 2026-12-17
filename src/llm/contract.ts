import { z } from "zod";
import { WireError } from "../cli/exit-codes.js";

/**
 * bridge-llm: 1.0 单价定价配置（预留给 3.x/4.x 按量计费）
 */
export const PricingSchema = z.object({
  inputPer1kTokens: z.number().nonnegative().optional(),
  outputPer1kTokens: z.number().nonnegative().optional(),
  currency: z.string().min(1).optional(),
});

export type PricingConfig = z.infer<typeof PricingSchema>;

/**
 * Provider.register 输入契约
 */
export const ProviderConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  baseUrl: z.string().url(),
  apiKey: z.string().min(1),
  model: z.string().min(1),
  embeddingModel: z.string().min(1).optional(),
  priority: z.number().int().optional(),
  timeoutMs: z.number().int().positive().optional(),
  tenant: z.string().min(1).default("local"),
  pricing: PricingSchema.optional(),
});

export type ProviderConfigInput = z.input<typeof ProviderConfigSchema>;
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

export const LlmMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
});

/**
 * LLM.complete 输入契约
 */
export const LlmCompleteRequestSchema = z
  .object({
    prompt: z.string().optional(),
    messages: z.array(LlmMessageSchema).optional(),
    model: z.string().min(1).optional(),
    providerId: z.string().min(1).optional(),
    temperature: z.number().min(0).max(2).optional(),
    maxTokens: z.number().int().positive().optional(),
    tenant: z.string().min(1).optional(),
    traceId: z.string().min(1).optional(),
  })
  .superRefine((req, ctx) => {
    const hasPrompt = req.prompt !== undefined && req.prompt.length > 0;
    const hasMessages = req.messages !== undefined && req.messages.length > 0;
    if (!hasPrompt && !hasMessages) {
      ctx.addIssue({
        code: "custom",
        path: ["prompt"],
        message: "Either non-empty 'prompt' or non-empty 'messages' is required",
      });
    }
  });

export type LlmCompleteRequest = z.infer<typeof LlmCompleteRequestSchema>;

export const LlmUsageSchema = z.object({
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  estimated: z.boolean().optional(),
});

export const LlmCompleteResponseSchema = z.object({
  text: z.string(),
  usage: LlmUsageSchema,
  traceId: z.string().min(1),
  providerId: z.string().min(1),
  model: z.string().min(1),
  tenant: z.string().min(1),
  estimatedCost: z.number().nonnegative().optional(),
});

export type LlmCompleteResponse = z.infer<typeof LlmCompleteResponseSchema>;

/**
 * Embed.create 输入与输出契约
 */
export const EmbedCreateRequestSchema = z.object({
  input: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  model: z.string().min(1).optional(),
  providerId: z.string().min(1).optional(),
  tenant: z.string().min(1).optional(),
  traceId: z.string().min(1).optional(),
});

export type EmbedCreateRequest = z.infer<typeof EmbedCreateRequestSchema>;

export const EmbedCreateResponseSchema = z.object({
  embeddings: z.array(z.array(z.number())),
  usage: z.object({
    promptTokens: z.number().int().nonnegative(),
    estimated: z.boolean().optional(),
  }),
  traceId: z.string().min(1),
  providerId: z.string().min(1),
  model: z.string().min(1),
  tenant: z.string().min(1),
  estimatedCost: z.number().nonnegative().optional(),
});

export type EmbedCreateResponse = z.infer<typeof EmbedCreateResponseSchema>;

export type OptionalCompleteResult =
  | { readonly skipped: false; readonly result: LlmCompleteResponse }
  | { readonly skipped: true; readonly reason: "LLM_UNAVAILABLE" };

/**
 * Usage.meter 单条调用计量记录
 */
export const UsageRecordSchema = z.object({
  traceId: z.string().min(1),
  operation: z.enum(["complete", "embed"]),
  providerId: z.string().min(1),
  model: z.string().min(1),
  tenant: z.string().min(1),
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  estimatedCost: z.number().nonnegative().optional(),
  currency: z.string().min(1).optional(),
  recordedAt: z.iso.datetime({ offset: true }),
});

export type UsageRecord = z.infer<typeof UsageRecordSchema>;

export interface UsageQueryFilter {
  readonly tenant?: string;
  readonly model?: string;
  readonly providerId?: string;
}

export interface UsageBucket {
  readonly calls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly estimatedCost: number;
}

export interface UsageSummary {
  readonly totals: UsageBucket;
  readonly byModel: Readonly<Record<string, UsageBucket>>;
  readonly byTenant: Readonly<Record<string, UsageBucket>>;
  readonly records: readonly UsageRecord[];
}

export interface UsageMeterStore {
  record(entry: UsageRecord): Promise<void>;
  query(filter?: UsageQueryFilter): Promise<UsageSummary>;
}

/**
 * bridge-llm: 1.0 统一适配器契约
 */
export interface LlmAdapter {
  register(config: ProviderConfigInput): ProviderConfig;
  complete(request: LlmCompleteRequest): Promise<LlmCompleteResponse>;
  embed(request: EmbedCreateRequest): Promise<EmbedCreateResponse>;
  meter(filter?: UsageQueryFilter): Promise<UsageSummary>;
}

/**
 * 按 bridge-llm 契约校验输入，非法参数统一抛 INVALID_INPUT（退出码 2）
 */
export function parseBridgeInput<T>(
  schema: z.ZodType<T>,
  input: unknown,
  label: string,
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new WireError("INVALID_INPUT", `${label} validation failed: ${details}`);
  }
  return parsed.data;
}
