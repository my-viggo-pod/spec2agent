import { WireError } from "../core/exit-codes.js";
import { ByokLlmAdapter } from "./byok-adapter.js";
import {
  EmbedCreateRequestSchema,
  LlmCompleteRequestSchema,
  parseBridgeInput,
  type EmbedCreateRequest,
  type EmbedCreateResponse,
  type LlmAdapter,
  type LlmCompleteRequest,
  type LlmCompleteResponse,
  type OptionalCompleteResult,
  type ProviderConfigInput,
  type RedactedProviderConfig,
  type UsageMeterStore,
  type UsageQueryFilter,
  type UsageSummary,
} from "./contract.js";
import { NullLlmAdapter } from "./null-adapter.js";

/**
 * 统一 LLM 门面：
 * - 统一在入口校验请求 Schema（保证 0 Provider 时也对非法入参抛出 INVALID_INPUT / 2）
 * - 有注册 Provider 时委托给 ByokLlmAdapter 执行推理与有序 failover
 * - 无 Provider 时自动回落至 NullLlmAdapter（零外部网络请求）
 * - 为可选语义增强提供静默跳过能力 completeOptional()
 */
export class LlmAdapterFacade implements LlmAdapter {
  private readonly byok: ByokLlmAdapter;
  private readonly fallback: NullLlmAdapter;

  public constructor(options: {
    readonly usageStore?: UsageMeterStore;
    readonly now?: () => Date;
    readonly traceIdGenerator?: () => string;
  } = {}) {
    this.byok = new ByokLlmAdapter(options);
    this.fallback = new NullLlmAdapter();
  }

  public register(config: ProviderConfigInput): RedactedProviderConfig {
    return this.byok.register(config);
  }

  public listProviders(): readonly RedactedProviderConfig[] {
    return this.byok.listProviders();
  }

  /** 强推理调用：先校验输入，无 Provider 或全部 Provider 失败时抛出 LLM_UNAVAILABLE（退出码 5） */
  public async complete(request: LlmCompleteRequest): Promise<LlmCompleteResponse> {
    const validated = parseBridgeInput(LlmCompleteRequestSchema, request, "LLM.complete");
    if (this.byok.listProviders().length === 0) {
      return this.fallback.complete();
    }
    return this.byok.complete(validated);
  }

  /**
   * 可选语义增强调用（如图片描述 / Mock 语义增强）：
   * 先校验输入契约（非法输入仍抛 INVALID_INPUT）；无 Key 或全部 Provider 不可用时静默跳过
   */
  public async completeOptional(
    request: LlmCompleteRequest,
  ): Promise<OptionalCompleteResult> {
    const validated = parseBridgeInput(LlmCompleteRequestSchema, request, "LLM.complete");
    if (this.byok.listProviders().length === 0) {
      return { skipped: true, reason: "LLM_UNAVAILABLE" };
    }
    try {
      const result = await this.byok.complete(validated);
      return { skipped: false, result };
    } catch (err) {
      if (err instanceof WireError && err.code === "LLM_UNAVAILABLE") {
        return { skipped: true, reason: "LLM_UNAVAILABLE" };
      }
      throw err;
    }
  }

  /** 强向量嵌入调用：先校验输入，无 Provider 或全部失败时抛出 LLM_UNAVAILABLE（退出码 5） */
  public async embed(request: EmbedCreateRequest): Promise<EmbedCreateResponse> {
    const validated = parseBridgeInput(EmbedCreateRequestSchema, request, "Embed.create");
    if (this.byok.listProviders().length === 0) {
      return this.fallback.embed();
    }
    return this.byok.embed(validated);
  }

  public async meter(filter?: UsageQueryFilter): Promise<UsageSummary> {
    return this.byok.meter(filter);
  }
}
