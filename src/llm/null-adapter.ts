import { WireError } from "../cli/exit-codes.js";
import {
  ProviderConfigSchema,
  type EmbedCreateRequest,
  type EmbedCreateResponse,
  type LlmAdapter,
  type LlmCompleteRequest,
  type LlmCompleteResponse,
  type ProviderConfig,
  type ProviderConfigInput,
  type UsageQueryFilter,
  type UsageSummary,
  parseBridgeInput,
} from "./contract.js";
import { InMemoryUsageMeterStore } from "./usage-meter.js";

/**
 * 离线 / 无 Key 空适配器：保证零外部网络调用，强推理立即抛出 LLM_UNAVAILABLE（退出码 5）
 */
export class NullLlmAdapter implements LlmAdapter {
  private readonly store = new InMemoryUsageMeterStore();

  public register(config: ProviderConfigInput): ProviderConfig {
    return parseBridgeInput(ProviderConfigSchema, config, "Provider.register");
  }

  public async complete(): Promise<LlmCompleteResponse> {
    throw new WireError(
      "LLM_UNAVAILABLE",
      "No LLM provider configured; required completion is unavailable offline",
      {
        hint: "Configure a BYOK provider via Provider.register or use completeOptional() for enhancement steps",
      },
    );
  }

  public async embed(): Promise<EmbedCreateResponse> {
    throw new WireError(
      "LLM_UNAVAILABLE",
      "No LLM provider configured; embedding creation is unavailable offline",
      {
        hint: "Configure a BYOK provider with an embeddingModel via Provider.register",
      },
    );
  }

  public async meter(filter?: UsageQueryFilter): Promise<UsageSummary> {
    return this.store.query(filter);
  }
}
