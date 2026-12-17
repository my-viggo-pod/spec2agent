import { randomUUID } from "node:crypto";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError, embed, embedMany, generateText } from "ai";
import { WireError } from "../cli/exit-codes.js";
import {
  EmbedCreateRequestSchema,
  LlmCompleteRequestSchema,
  ProviderConfigSchema,
  parseBridgeInput,
  type EmbedCreateRequest,
  type EmbedCreateResponse,
  type LlmAdapter,
  type LlmCompleteRequest,
  type LlmCompleteResponse,
  type ProviderConfig,
  type ProviderConfigInput,
  type UsageMeterStore,
  type UsageQueryFilter,
  type UsageSummary,
} from "./contract.js";
import {
  InMemoryUsageMeterStore,
  calculateEstimatedCost,
} from "./usage-meter.js";

interface RegisteredProvider {
  readonly config: ProviderConfig;
  readonly registrationOrder: number;
}

function extractHttpStatus(err: unknown): number | undefined {
  if (APICallError.isInstance(err)) {
    return err.statusCode;
  }
  if (err && typeof err === "object" && "statusCode" in err) {
    const code = (err as { statusCode?: unknown }).statusCode;
    if (typeof code === "number") return code;
  }
  return undefined;
}

function isAuthOrBadRequestError(statusCode: number | undefined): boolean {
  if (statusCode === undefined) return false;
  return statusCode === 400 || statusCode === 401 || statusCode === 403 || statusCode === 404;
}

/**
 * 个人层 BYOK 多模型适配器：
 * 基于 Vercel AI SDK (ai + @ai-sdk/openai-compatible)，支持按优先级排序 failover 与单次用量计量
 */
export class ByokLlmAdapter implements LlmAdapter {
  private readonly providers: RegisteredProvider[] = [];
  private readonly usageStore: UsageMeterStore;
  private readonly now: () => Date;
  private readonly traceIdGenerator: () => string;
  private sequence = 0;

  public constructor(options: {
    readonly usageStore?: UsageMeterStore;
    readonly now?: () => Date;
    readonly traceIdGenerator?: () => string;
  } = {}) {
    this.usageStore = options.usageStore ?? new InMemoryUsageMeterStore();
    this.now = options.now ?? (() => new Date());
    this.traceIdGenerator = options.traceIdGenerator ?? (() => randomUUID());
  }

  /** 注册或更新 BYOK Provider（默认 tenant 为 "local"） */
  public register(config: ProviderConfigInput): ProviderConfig {
    const parsed = parseBridgeInput(ProviderConfigSchema, config, "Provider.register");
    const existingIndex = this.providers.findIndex((p) => p.config.id === parsed.id);
    if (existingIndex >= 0) {
      const order = this.providers[existingIndex]!.registrationOrder;
      this.providers[existingIndex] = { config: parsed, registrationOrder: order };
    } else {
      this.sequence += 1;
      this.providers.push({ config: parsed, registrationOrder: this.sequence });
    }
    return parsed;
  }

  /** 返回当前已注册的 Provider 列表（按 priority 升序与注册顺序排列） */
  public listProviders(): readonly ProviderConfig[] {
    return [...this.providers]
      .sort((a, b) => {
        const prioDiff = (a.config.priority ?? 100) - (b.config.priority ?? 100);
        return prioDiff !== 0 ? prioDiff : a.registrationOrder - b.registrationOrder;
      })
      .map((item) => item.config);
  }

  /** 按注册顺序执行文本生成并在瞬态错误时 failover 至下一可用 Provider */
  public async complete(request: LlmCompleteRequest): Promise<LlmCompleteResponse> {
    const req = parseBridgeInput(LlmCompleteRequestSchema, request, "LLM.complete");
    const candidates = this.selectCandidates(req.providerId);
    const traceId = req.traceId ?? this.traceIdGenerator();

    if (candidates.length === 0) {
      throw new WireError(
        "LLM_UNAVAILABLE",
        "No LLM provider registered for completion",
        { hint: "Register at least one BYOK provider before calling LLM.complete" },
      );
    }

    const failedAuthKeys = new Set<string>();
    const errors: string[] = [];

    for (const providerCfg of candidates) {
      if (failedAuthKeys.has(providerCfg.apiKey)) {
        errors.push(`${providerCfg.id}: skipped due to rejected credential`);
        continue;
      }

      const modelId = req.model ?? providerCfg.model;
      const tenant = req.tenant ?? providerCfg.tenant ?? "local";
      const timeoutMs = providerCfg.timeoutMs ?? 30_000;

      try {
        const client = createOpenAICompatible({
          name: providerCfg.name ?? providerCfg.id,
          baseURL: providerCfg.baseUrl,
          apiKey: providerCfg.apiKey,
        });

        const promptPart =
          req.messages !== undefined
            ? { messages: req.messages }
            : { prompt: req.prompt! };

        const result = await generateText({
          model: client.chatModel(modelId),
          ...promptPart,
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          ...(req.maxTokens !== undefined ? { maxOutputTokens: req.maxTokens } : {}),
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(timeoutMs),
        });

        const rawIn = result.usage?.inputTokens;
        const rawOut = result.usage?.outputTokens;
        const estimated = rawIn === undefined || rawOut === undefined;
        const promptTokens = rawIn ?? 0;
        const completionTokens = rawOut ?? 0;
        const estimatedCost = calculateEstimatedCost(
          promptTokens,
          completionTokens,
          providerCfg.pricing,
        );

        await this.usageStore.record({
          traceId,
          operation: "complete",
          providerId: providerCfg.id,
          model: modelId,
          tenant,
          promptTokens,
          completionTokens,
          ...(estimatedCost !== undefined ? { estimatedCost } : {}),
          ...(providerCfg.pricing?.currency !== undefined
            ? { currency: providerCfg.pricing.currency }
            : {}),
          recordedAt: this.now().toISOString(),
        });

        return {
          text: result.text,
          usage: {
            promptTokens,
            completionTokens,
            ...(estimated ? { estimated: true } : {}),
          },
          traceId,
          providerId: providerCfg.id,
          model: modelId,
          tenant,
          ...(estimatedCost !== undefined ? { estimatedCost } : {}),
        };
      } catch (err) {
        const status = extractHttpStatus(err);
        if (status === 401 || status === 403) {
          failedAuthKeys.add(providerCfg.apiKey);
        } else if (isAuthOrBadRequestError(status)) {
          errors.push(`${providerCfg.id}: HTTP ${status}`);
          continue;
        }
        const message = err instanceof Error ? err.message : String(err);
        errors.push(`${providerCfg.id}: ${message}`);
      }
    }

    throw new WireError(
      "LLM_UNAVAILABLE",
      `All registered LLM providers failed: ${errors.join("; ")}`,
      {
        hint: "Verify provider endpoint reachability, API key validity, or retry later",
      },
    );
  }

  /** 按注册顺序执行向量嵌入生成并在失败时 failover */
  public async embed(request: EmbedCreateRequest): Promise<EmbedCreateResponse> {
    const req = parseBridgeInput(EmbedCreateRequestSchema, request, "Embed.create");
    const candidates = this.selectCandidates(req.providerId);
    const traceId = req.traceId ?? this.traceIdGenerator();

    if (candidates.length === 0) {
      throw new WireError(
        "LLM_UNAVAILABLE",
        "No LLM provider registered for embedding creation",
        { hint: "Register a BYOK provider with an embeddingModel first" },
      );
    }

    const failedAuthKeys = new Set<string>();
    const errors: string[] = [];

    for (const providerCfg of candidates) {
      if (failedAuthKeys.has(providerCfg.apiKey)) {
        errors.push(`${providerCfg.id}: skipped due to rejected credential`);
        continue;
      }

      const modelId = req.model ?? providerCfg.embeddingModel ?? providerCfg.model;
      const tenant = req.tenant ?? providerCfg.tenant ?? "local";
      const timeoutMs = providerCfg.timeoutMs ?? 30_000;

      try {
        const client = createOpenAICompatible({
          name: providerCfg.name ?? providerCfg.id,
          baseURL: providerCfg.baseUrl,
          apiKey: providerCfg.apiKey,
        });
        const embeddingModel = client.embeddingModel(modelId);

        let embeddings: number[][];
        let rawTokens: number | undefined;

        if (typeof req.input === "string") {
          const single = await embed({
            model: embeddingModel,
            value: req.input,
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(timeoutMs),
          });
          embeddings = [single.embedding];
          rawTokens = single.usage?.tokens;
        } else {
          const batch = await embedMany({
            model: embeddingModel,
            values: [...req.input],
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(timeoutMs),
          });
          embeddings = batch.embeddings;
          rawTokens = batch.usage?.tokens;
        }

        const estimated = rawTokens === undefined || Number.isNaN(rawTokens);
        const promptTokens = estimated ? 0 : rawTokens!;
        const estimatedCost = calculateEstimatedCost(
          promptTokens,
          0,
          providerCfg.pricing,
        );

        await this.usageStore.record({
          traceId,
          operation: "embed",
          providerId: providerCfg.id,
          model: modelId,
          tenant,
          promptTokens,
          completionTokens: 0,
          ...(estimatedCost !== undefined ? { estimatedCost } : {}),
          ...(providerCfg.pricing?.currency !== undefined
            ? { currency: providerCfg.pricing.currency }
            : {}),
          recordedAt: this.now().toISOString(),
        });

        return {
          embeddings,
          usage: {
            promptTokens,
            ...(estimated ? { estimated: true } : {}),
          },
          traceId,
          providerId: providerCfg.id,
          model: modelId,
          tenant,
          ...(estimatedCost !== undefined ? { estimatedCost } : {}),
        };
      } catch (err) {
        const status = extractHttpStatus(err);
        if (status === 401 || status === 403) {
          failedAuthKeys.add(providerCfg.apiKey);
        }
        const message = err instanceof Error ? err.message : String(err);
        errors.push(`${providerCfg.id}: ${message}`);
      }
    }

    throw new WireError(
      "LLM_UNAVAILABLE",
      `All registered embedding providers failed: ${errors.join("; ")}`,
      {
        hint: "Verify embedding provider endpoint reachability or retry later",
      },
    );
  }

  /** 查询用量聚合统计 */
  public async meter(filter?: UsageQueryFilter): Promise<UsageSummary> {
    return this.usageStore.query(filter);
  }

  private selectCandidates(preferredProviderId?: string): readonly ProviderConfig[] {
    const ordered = this.listProviders();
    if (!preferredProviderId) return ordered;
    return ordered.filter((cfg) => cfg.id === preferredProviderId);
  }
}
