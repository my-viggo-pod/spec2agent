import { WireError } from "../../core/exit-codes.js";
import { isLoopbackHost, readResponseTextBounded } from "../../core/network-guard.js";
import type {
  EmbeddingBatchRequest,
  EmbeddingBatchResult,
  EmbeddingStrategy,
} from "../types.js";

const MAX_EMBEDDING_RESPONSE_BYTES = 16 * 1024 * 1024;

/**
 * 校验本地自托管嵌入端点仅指向本机 loopback，严禁数据外泄至公网非本地接口
 */
export function assertLoopbackEmbeddingUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new WireError(
      "INVALID_ARGUMENT",
      `Invalid local embedding baseUrl '${rawUrl}'`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WireError(
      "PERMISSION_DENIED",
      `Unsupported embedding URL protocol '${parsed.protocol}'. Only http/https loopback allowed`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new WireError(
      "PERMISSION_DENIED",
      "Embedding URL must not embed credentials",
    );
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!isLoopbackHost(hostname)) {
    throw new WireError(
      "PERMISSION_DENIED",
      `Refusing non-loopback embedding host '${hostname}' in personal offline mode`,
      {
        hint: "Personal mode only permits self-hosted loopback endpoints (127.0.0.1, localhost, ::1)",
      },
    );
  }
  return parsed;
}

export interface LoopbackEmbeddingOptions {
  readonly baseUrl: string;
  readonly modelId: string;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
  readonly allowDegradeOnError?: boolean;
}

/**
 * F11 个人本机自托管嵌入适配器（例如本地 Ollama / OpenAI-compatible 服务，仅限 loopback）
 */
export class LoopbackEmbeddingStrategy implements EmbeddingStrategy {
  public readonly id = "loopback-embedding";
  private readonly endpointUrl: string;
  private readonly defaultModelId: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly allowDegradeOnError: boolean;

  public constructor(options: LoopbackEmbeddingOptions) {
    const validated = assertLoopbackEmbeddingUrl(options.baseUrl);
    const trimmedPath = validated.pathname.replace(/\/+$/, "");
    this.endpointUrl = trimmedPath.endsWith("/embeddings")
      ? validated.toString()
      : `${validated.origin}${trimmedPath}/embeddings`;
    this.defaultModelId = options.modelId;
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.allowDegradeOnError = options.allowDegradeOnError ?? true;
  }

  public async embedBatch(req: EmbeddingBatchRequest): Promise<EmbeddingBatchResult> {
    const model = req.modelId ?? this.defaultModelId;
    if (req.texts.length === 0) {
      return {
        embeddings: [],
        modelId: model,
        dimensions: 0,
        degraded: null,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (this.apiKey) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }

      const response = await fetch(this.endpointUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          input: req.texts,
        }),
        redirect: "error",
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const rawText = await readResponseTextBounded(response, MAX_EMBEDDING_RESPONSE_BYTES);
      const body = JSON.parse(rawText) as {
        data?: Array<{ index?: number; embedding?: number[] }>;
        embeddings?: number[][];
      };

      let vectors: number[][];
      if (Array.isArray(body.data)) {
        vectors = [...body.data]
          .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
          .map((item) => item.embedding ?? []);
      } else if (Array.isArray(body.embeddings)) {
        vectors = body.embeddings;
      } else {
        throw new Error("Missing embeddings data array in response");
      }

      if (vectors.length !== req.texts.length) {
        throw new Error(
          `Embedding count mismatch: expected ${req.texts.length}, got ${vectors.length}`,
        );
      }

      const dimensions = vectors[0]?.length ?? 0;
      return {
        embeddings: vectors,
        modelId: model,
        dimensions,
        degraded: null,
      };
    } catch (err) {
      if (!this.allowDegradeOnError) {
        throw new WireError(
          "KB_UNAVAILABLE",
          `Local embedding endpoint failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return {
        embeddings: null,
        modelId: model,
        dimensions: 0,
        degraded: "bm25",
        degradedReason: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
