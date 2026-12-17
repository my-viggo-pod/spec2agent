import { z } from "zod";
import { validateSchema } from "../core/schema-validation.js";

export const parseBridgeInput = validateSchema;

const MAX_TIMEOUT_MS = 2_147_483_647;

function stripIpv6Brackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]")
    ? host.slice(1, -1).toLowerCase()
    : host.toLowerCase();
}

function isMetadataOrLinkLocalHost(hostname: string): boolean {
  const host = stripIpv6Brackets(hostname);
  if (
    host === "metadata.google.internal" ||
    host === "metadata" ||
    host === "fd00:ec2::254"
  ) {
    return true;
  }
  if (host.startsWith("169.254.") || host.startsWith("fe80:")) {
    return true;
  }
  return false;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = stripIpv6Brackets(hostname);
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::"
  ) {
    return true;
  }
  if (host.startsWith("127.") || host.startsWith("10.") || host.startsWith("192.168.")) {
    return true;
  }
  const m172 = /^172\.(\d{1,3})\./.exec(host);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (host.startsWith("fc") || host.startsWith("fd")) {
    return true;
  }
  return false;
}

/**
 * bridge-llm: 1.0 单价定价配置（预留给 3.x/4.x 按量计费）
 */
export const PricingSchema = z.strictObject({
  inputPer1kTokens: z.number().nonnegative().optional(),
  outputPer1kTokens: z.number().nonnegative().optional(),
  currency: z.string().trim().min(1).optional(),
});

export type PricingConfig = z.infer<typeof PricingSchema>;

/**
 * Provider.register 输入契约：限制 HTTP/HTTPS 协议、禁止内嵌凭证并阻断云元数据 SSRF
 */
export const ProviderConfigSchema = z
  .strictObject({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1).optional(),
    baseUrl: z.string().url(),
    apiKey: z.string().trim().min(1),
    model: z.string().trim().min(1),
    embeddingModel: z.string().trim().min(1).optional(),
    priority: z.number().int().optional(),
    timeoutMs: z.number().int().positive().max(MAX_TIMEOUT_MS).optional(),
    tenant: z.string().trim().min(1).default("local"),
    allowPrivateNetwork: z.boolean().optional(),
    pricing: PricingSchema.optional(),
  })
  .superRefine((cfg, ctx) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(cfg.baseUrl);
    } catch {
      ctx.addIssue({
        code: "custom",
        path: ["baseUrl"],
        message: "baseUrl must be a valid URL",
      });
      return;
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      ctx.addIssue({
        code: "custom",
        path: ["baseUrl"],
        message: `Unsupported protocol '${parsedUrl.protocol}'; only http: and https: are allowed`,
      });
    }

    if (parsedUrl.username || parsedUrl.password) {
      ctx.addIssue({
        code: "custom",
        path: ["baseUrl"],
        message: "baseUrl must not embed userinfo credentials",
      });
    }

    if (isMetadataOrLinkLocalHost(parsedUrl.hostname)) {
      ctx.addIssue({
        code: "custom",
        path: ["baseUrl"],
        message: "Cloud metadata and link-local baseUrl targets are forbidden",
      });
    }

    const allowPrivate = cfg.allowPrivateNetwork ?? cfg.tenant === "local";
    if (!allowPrivate && isPrivateOrLoopbackHost(parsedUrl.hostname)) {
      ctx.addIssue({
        code: "custom",
        path: ["baseUrl"],
        message:
          "Private or loopback baseUrl requires tenant='local' or allowPrivateNetwork=true",
      });
    }
  });

export type ProviderConfigInput = z.input<typeof ProviderConfigSchema>;
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

/** 脱敏后的 Provider 只读投影（不暴露明文 apiKey） */
export type RedactedProviderConfig = Omit<ProviderConfig, "apiKey"> & {
  readonly apiKeyRedacted: "***";
};

export function toRedactedProviderConfig(
  cfg: ProviderConfig,
): RedactedProviderConfig {
  const { apiKey: _secret, ...rest } = cfg;
  return { ...rest, apiKeyRedacted: "***" };
}

export const LlmMessageSchema = z.strictObject({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
});

/**
 * LLM.complete 输入契约（严格要求非空 prompt 或非空 messages）
 */
export const LlmCompleteRequestSchema = z
  .strictObject({
    prompt: z.string().min(1).optional(),
    messages: z.array(LlmMessageSchema).min(1).optional(),
    model: z.string().trim().min(1).optional(),
    providerId: z.string().trim().min(1).optional(),
    temperature: z.number().min(0).max(2).optional(),
    maxTokens: z.number().int().positive().optional(),
    tenant: z.string().trim().min(1).optional(),
    traceId: z.string().trim().min(1).optional(),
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

export const LlmUsageSchema = z.strictObject({
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  estimated: z.boolean().optional(),
});

export const LlmCompleteResponseSchema = z.strictObject({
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
export const EmbedCreateRequestSchema = z.strictObject({
  input: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  model: z.string().trim().min(1).optional(),
  providerId: z.string().trim().min(1).optional(),
  tenant: z.string().trim().min(1).optional(),
  traceId: z.string().trim().min(1).optional(),
});

export type EmbedCreateRequest = z.infer<typeof EmbedCreateRequestSchema>;

export const EmbedCreateResponseSchema = z.strictObject({
  embeddings: z.array(z.array(z.number())),
  usage: z.strictObject({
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
export const UsageRecordSchema = z.strictObject({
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
  register(config: ProviderConfigInput): RedactedProviderConfig;
  complete(request: LlmCompleteRequest): Promise<LlmCompleteResponse>;
  embed(request: EmbedCreateRequest): Promise<EmbedCreateResponse>;
  meter(filter?: UsageQueryFilter): Promise<UsageSummary>;
}
