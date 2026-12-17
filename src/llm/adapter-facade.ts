import { WireError } from "../cli/exit-codes.js";
import { ByokLlmAdapter } from "./byok-adapter.js";
import type {
  EmbedCreateRequest,
  EmbedCreateResponse,
  LlmAdapter,
  LlmCompleteRequest,
  LlmCompleteResponse,
  OptionalCompleteResult,
  ProviderConfig,
  ProviderConfigInput,
  UsageMeterStore,
  UsageQueryFilter,
  UsageSummary,
} from "./contract.js";
import { NullLlmAdapter } from "./null-adapter.js";

/**
 * 统一 LLM 门面：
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

  public register(config: ProviderConfigInput): ProviderConfig {
    return this.byok.register(config);
  }

  public listProviders(): readonly ProviderConfig[] {
    return this.byok.listProviders();
  }

  /** 强推理调用：无 Provider 或全部 Provider 失败时抛出 LLM_UNAVAILABLE（退出码 5） */
  public async complete(request: LlmCompleteRequest): Promise<LlmCompleteResponse> {
    if (this.byok.listProviders().length === 0) {
      return this.fallback.complete();
    }
    return this.byok.complete(request);
  }

  /**
   * 可选语义增强调用（如图片描述 / Mock 语义增强）：
   * 无 Key 或全部 Provider 不可用时返回 { skipped: true, reason: "LLM_UNAVAILABLE" }，绝不阻塞主链路
   */
  public async completeOptional(
    request: LlmCompleteRequest,
  ): Promise<OptionalCompleteResult> {
    if (this.byok.listProviders().length === 0) {
      return { skipped: true, reason: "LLM_UNAVAILABLE" };
    }
    try {
      const result = await this.byok.complete(request);
      return { skipped: false, result };
    } catch (err) {
      if (
        err instanceof WireError &&
        (err.code === "LLM_UNAVAILABLE" || err.code === "WORKER_TIMEOUT")
      ) {
        return { skipped: true, reason: "LLM_UNAVAILABLE" };
      }
      throw err;
    }
  }

  /** 强向量嵌入调用：无 Provider 或全部失败时抛出 LLM_UNAVAILABLE（退出码 5） */
  public async embed(request: EmbedCreateRequest): Promise<EmbedCreateResponse> {
    if (this.byok.listProviders().length === 0) {
      return this.fallback.embed();
    }
    return this.byok.embed(request);
  }

  public async meter(filter?: UsageQueryFilter): Promise<UsageSummary> {
    return this.byok.meter(filter);
  }
}
