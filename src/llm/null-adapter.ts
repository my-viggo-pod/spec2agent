import { WireError } from "../core/exit-codes.js";
import {
  ProviderConfigSchema,
  parseBridgeInput,
  toRedactedProviderConfig,
  type EmbedCreateResponse,
  type LlmAdapter,
  type LlmCompleteResponse,
  type ProviderConfigInput,
  type RedactedProviderConfig,
  type UsageQueryFilter,
  type UsageSummary,
} from "./contract.js";
import { InMemoryUsageMeterStore } from "./usage-meter.js";

/**
 * 离线 / 无 Key 空适配器：保证零外部网络调用，强推理立即抛出 LLM_UNAVAILABLE（退出码 5）
 */
export class NullLlmAdapter implements LlmAdapter {
  private readonly store = new InMemoryUsageMeterStore();

  public register(config: ProviderConfigInput): RedactedProviderConfig {
    const parsed = parseBridgeInput(ProviderConfigSchema, config, "Provider.register");
    return toRedactedProviderConfig(parsed);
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
