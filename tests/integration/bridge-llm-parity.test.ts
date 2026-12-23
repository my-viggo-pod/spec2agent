import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";
import { ExitCodeRegistry } from "../../src/core/exit-codes.js";
import { LlmAdapterFacade } from "../../src/llm/adapter-facade.js";
import {
  EmbedCreateRequestSchema,
  LlmCompleteRequestSchema,
  ProviderConfigSchema,
} from "../../src/llm/contract.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

/**
 * 通过 SPEC2AGENT_SPEC_ROOT 定位 foundation/llm-adapter 规范文件：
 * 归档前读活跃 Change，归档后自动读取 openspec/specs/
 */
function resolveLlmSpecPath(): string {
  const specRoot =
    process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
  const activeChangeSpec = path.join(
    specRoot,
    "openspec/changes/add-llm-adapter-core/specs/foundation/llm-adapter/spec.md",
  );
  if (fs.existsSync(activeChangeSpec)) {
    return activeChangeSpec;
  }
  const mainSpec = path.join(
    specRoot,
    "openspec/specs/foundation/llm-adapter/spec.md",
  );
  if (fs.existsSync(mainSpec)) {
    return mainSpec;
  }
  throw new Error(
    `Cannot locate foundation/llm-adapter/spec.md under ${specRoot}`,
  );
}

describe("bridge-llm: 1.0 Spec-Code Parity", () => {
  it.skipIf(!hasSpecRepo())("matches foundation/llm-adapter/spec.md contract, optional tenant/pricing fields, and exit code 5", async () => {
    const specText = fs.readFileSync(resolveLlmSpecPath(), "utf8");

    // 1. 确认 spec 中定义的四接口名称存在且 Facade 全部暴露对应方法
    for (const apiName of [
      "Provider.register",
      "LLM.complete",
      "Embed.create",
      "Usage.meter",
    ]) {
      expect(specText).toContain(apiName);
    }

    const facade = new LlmAdapterFacade();
    expect(typeof facade.register).toBe("function");
    expect(typeof facade.complete).toBe("function");
    expect(typeof facade.completeOptional).toBe("function");
    expect(typeof facade.embed).toBe("function");
    expect(typeof facade.meter).toBe("function");

    // 2. 校验可选 tenant（默认 local）与 pricing 字段契约
    const registered = ProviderConfigSchema.parse({
      id: "parity-p1",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "sk-parity",
      model: "qwen2.5",
      pricing: { inputPer1kTokens: 0.05, outputPer1kTokens: 0.1, currency: "USD" },
    });
    expect(registered.tenant).toBe("local");
    expect(registered.pricing?.currency).toBe("USD");

    const facadeRegistered = facade.register({
      id: "parity-p1",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "sk-parity-secret",
      model: "qwen2.5",
    });
    expect(facadeRegistered.apiKeyRedacted).toBe("***");
    expect("apiKey" in facadeRegistered).toBe(false);

    const customTenantReq = LlmCompleteRequestSchema.parse({
      prompt: "hello",
      tenant: "org-1",
    });
    expect(customTenantReq.tenant).toBe("org-1");

    const embedReq = EmbedCreateRequestSchema.parse({
      input: "api endpoint",
      tenant: "org-1",
    });
    expect(embedReq.tenant).toBe("org-1");

    // 3. 校验 LLM_UNAVAILABLE 退出码 5 与三态 retryable=true
    const entry = ExitCodeRegistry.getByCode("LLM_UNAVAILABLE");
    expect(entry.exitCode).toBe(5);
    expect(entry.retryable).toBe(true);
    expect(specText).toContain("exit code 5");
    expect(specText).toContain("retryable: true");

    // 4. 校验 completeOptional 静默跳过返回体与 spec 一致
    expect(specText).toContain('{ skipped: true, reason: "LLM_UNAVAILABLE" }');
    const skipped = await facade.completeOptional({ prompt: "skip me" });
    expect(skipped).toEqual({ skipped: true, reason: "LLM_UNAVAILABLE" });
  });
});
