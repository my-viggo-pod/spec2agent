import fs from "node:fs";
import path from "node:path";
import { WireError } from "../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import type {
  EmbeddingBatchRequest,
  EmbeddingBatchResult,
  EmbeddingStrategy,
} from "../types.js";

/**
 * 可选本地 ONNX / @huggingface/transformers 进程内推理适配器接口（严禁任何公网下载/外呼）
 */
export interface LocalEmbeddingRuntime {
  readonly name: string;
  embed(texts: readonly string[]): Promise<readonly (readonly number[])[]>;
}

export interface LocalOnnxEmbeddingOptions {
  /** 模型标识（默认 local-onnx-offline-v1） */
  readonly modelId?: string;
  /** 本地模型目录或 .onnx 文件路径（严禁 http:// / https:// 远程地址） */
  readonly modelPath?: string;
  /** 可选工作区根路径（提供时强制约束 modelPath 不越界） */
  readonly workdir?: string;
  /** 本地编码维度（默认 128，仅用于内置零依赖确定性本地编码器） */
  readonly dimensions?: number;
  /** true 时要求本地 ONNX 运行时与模型文件就绪，缺失则显式抛出 KB_UNAVAILABLE */
  readonly strictOnnx?: boolean;
  /** 注入自定义本地 ONNX/Transformers 推理会话（便于离线单测或外部运行时挂载） */
  readonly runtime?: LocalEmbeddingRuntime;
}

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;

function assertLocalModelPath(
  modelPath: string | undefined,
  workdir?: string,
): string | undefined {
  if (!modelPath) return undefined;
  const trimmed = modelPath.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    throw new WireError(
      "PERMISSION_DENIED",
      `LocalOnnxEmbeddingStrategy forbids remote model URI '${trimmed}'`,
      {
        hint: "Provide a local filesystem path with local_files_only=true; remote downloads are disabled offline",
      },
    );
  }
  if (trimmed.startsWith("//") || trimmed.startsWith("\\\\") || trimmed.includes("\0")) {
    throw new WireError(
      "PERMISSION_DENIED",
      `LocalOnnxEmbeddingStrategy forbids unsafe model path '${trimmed}'`,
      {
        hint: "Provide a clean local filesystem path without UNC prefixes or null bytes",
      },
    );
  }
  return workdir ? assertWithinWorkdir(workdir, trimmed) : trimmed;
}

function fnv1a32(token: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < token.length; i += 1) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Unicode 词元 + CJK 单字/二元组 + 字符三元组提取，确保中英文混合检索均具高召回
 */
function extractLocalSemanticFeatures(text: string): string[] {
  const normalized = text.toLowerCase();
  const features: string[] = [];
  const words = normalized.match(/[\p{L}\p{N}_]+/gu) ?? [];
  for (const w of words) {
    if (CJK_CHAR_RE.test(w)) {
      const chars = [...w];
      for (let i = 0; i < chars.length; i += 1) {
        features.push(`c1:${chars[i]}`);
        if (i + 1 < chars.length) {
          features.push(`c2:${chars[i]}${chars[i + 1]}`);
        }
      }
    } else {
      features.push(`w:${w}`);
      if (w.length >= 4) {
        for (let i = 0; i <= w.length - 3; i += 1) {
          features.push(`g3:${w.slice(i, i + 3)}`);
        }
      }
    }
  }
  return features;
}

function encodeDeterministicLocalVector(text: string, dimensions: number): number[] {
  const vec = new Float64Array(dimensions);
  const features = extractLocalSemanticFeatures(text);
  for (const feat of features) {
    const h1 = fnv1a32(feat, 0x811c9dc5);
    const h2 = fnv1a32(feat, 0x9e3779b1);
    const idx = h1 % dimensions;
    const sign = (h2 & 1) === 0 ? 1 : -1;
    // 词级与中文二元组权重高于字符三元组
    const weight = feat.startsWith("w:") || feat.startsWith("c2:") ? 1.5 : 0.7;
    vec[idx] = (vec[idx] ?? 0) + sign * weight;
  }
  let normSq = 0;
  for (let i = 0; i < dimensions; i += 1) {
    normSq += vec[i]! * vec[i]!;
  }
  const norm = Math.sqrt(normSq);
  const out = new Array<number>(dimensions);
  if (norm > 0) {
    for (let i = 0; i < dimensions; i += 1) {
      out[i] = Number((vec[i]! / norm).toFixed(6));
    }
  } else {
    out.fill(0);
  }
  return out;
}

async function tryLoadTransformersLocalRuntime(
  modelPath: string,
): Promise<LocalEmbeddingRuntime | undefined> {
  if (!fs.existsSync(modelPath)) {
    return undefined;
  }
  try {
    // 动态可选加载 @huggingface/transformers（仅当本地已安装且严格 local_files_only: true）
    const modName = "@huggingface/transformers";
    const mod = (await import(modName)) as {
      env?: { allowRemoteModels?: boolean; allowLocalModels?: boolean };
      pipeline?: (
        task: string,
        model: string,
        opts?: Record<string, unknown>,
      ) => Promise<(input: string[], opts?: Record<string, unknown>) => Promise<{ tolist(): number[][] }>>;
    };
    if (mod.env) {
      mod.env.allowRemoteModels = false;
      mod.env.allowLocalModels = true;
    }
    if (typeof mod.pipeline !== "function") {
      return undefined;
    }
    const extractor = await mod.pipeline("feature-extraction", path.resolve(modelPath), {
      local_files_only: true,
    });
    return {
      name: "huggingface-transformers-local",
      async embed(texts: readonly string[]) {
        const tensor = await extractor([...texts], { pooling: "mean", normalize: true });
        return tensor.tolist();
      },
    };
  } catch {
    return undefined;
  }
}

/**
 * O05 C1 本地进程内嵌入策略（F11 Beta 增量）：
 * 资料不出本机、零公网外呼；优先使用注入/本地安装的 ONNX/Transformers 离线模型，
 * 未安装重型原生依赖时回退零依赖确定性 L2 归一化本地稠密编码器（strictOnnx=true 时显式报错）
 */
export class LocalOnnxEmbeddingStrategy implements EmbeddingStrategy {
  public readonly id = "local-onnx";
  public readonly modelId: string;
  private readonly modelPath?: string;
  private readonly dimensions: number;
  private readonly explicitDimensions?: number;
  private readonly strictOnnx: boolean;
  private runtimePromise?: Promise<LocalEmbeddingRuntime | undefined>;

  public constructor(options: LocalOnnxEmbeddingOptions = {}) {
    const safeModelPath = assertLocalModelPath(options.modelPath, options.workdir);
    this.modelId = options.modelId ?? "local-onnx-offline-v1";
    this.modelPath = safeModelPath;
    if (options.dimensions !== undefined) {
      if (!Number.isFinite(options.dimensions) || options.dimensions <= 0) {
        throw new WireError(
          "INVALID_ARGUMENT",
          `Invalid LocalOnnxEmbeddingStrategy dimensions '${String(options.dimensions)}'`,
        );
      }
      this.explicitDimensions = Math.floor(options.dimensions);
    }
    const rawDim = this.explicitDimensions ?? 128;
    this.dimensions = Math.max(16, Math.min(1024, rawDim));
    this.strictOnnx = options.strictOnnx ?? false;
    if (options.runtime) {
      this.runtimePromise = Promise.resolve(options.runtime);
    }
  }

  private resolveRuntime(): Promise<LocalEmbeddingRuntime | undefined> {
    if (!this.runtimePromise) {
      this.runtimePromise = this.modelPath
        ? tryLoadTransformersLocalRuntime(this.modelPath)
        : Promise.resolve(undefined);
    }
    return this.runtimePromise;
  }

  public async embedBatch(req: EmbeddingBatchRequest): Promise<EmbeddingBatchResult> {
    const effectiveModelId = req.modelId ?? this.modelId;
    if (req.texts.length === 0) {
      return {
        modelId: effectiveModelId,
        dimensions: this.dimensions,
        embeddings: [],
        degraded: null,
      };
    }

    const runtime = await this.resolveRuntime();
    if (runtime) {
      let vectors: readonly (readonly number[])[];
      try {
        vectors = await runtime.embed(req.texts);
      } catch (err) {
        if (err instanceof WireError) throw err;
        throw new WireError(
          "KB_UNAVAILABLE",
          `Local embedding runtime '${runtime.name}' failed: ${err instanceof Error ? err.message : String(err)}`,
          { retryable: true, cause: err },
        );
      }
      if (!Array.isArray(vectors) || vectors.length !== req.texts.length) {
        throw new WireError(
          "KB_UNAVAILABLE",
          `Local embedding runtime '${runtime.name}' returned ${Array.isArray(vectors) ? vectors.length : 0} vectors for ${req.texts.length} texts`,
        );
      }
      const firstDim = vectors[0]?.length ?? 0;
      if (firstDim <= 0) {
        throw new WireError(
          "KB_UNAVAILABLE",
          `Local embedding runtime '${runtime.name}' returned empty vectors`,
        );
      }
      if (this.explicitDimensions !== undefined && firstDim !== this.explicitDimensions) {
        throw new WireError(
          "KB_UNAVAILABLE",
          `Local embedding runtime '${runtime.name}' returned dimension ${firstDim}, expected ${this.explicitDimensions}`,
        );
      }
      for (let i = 0; i < vectors.length; i += 1) {
        const vec = vectors[i];
        if (!Array.isArray(vec) || vec.length !== firstDim || vec.some((v) => !Number.isFinite(v))) {
          throw new WireError(
            "KB_UNAVAILABLE",
            `Local embedding runtime '${runtime.name}' returned inconsistent or non-finite vector at index ${i}`,
          );
        }
      }
      return {
        modelId: effectiveModelId,
        dimensions: firstDim,
        embeddings: vectors,
        degraded: null,
      };
    }

    if (this.strictOnnx) {
      throw new WireError(
        "KB_UNAVAILABLE",
        `Local ONNX runtime or model path '${this.modelPath ?? "(unset)"}' is unavailable under strictOnnx mode`,
        {
          retryable: true,
          hint: "Install @huggingface/transformers and provide a local model directory, or omit strictOnnx to use built-in deterministic offline encoder",
        },
      );
    }

    const embeddings = req.texts.map((t) => encodeDeterministicLocalVector(t, this.dimensions));
    return {
      modelId: effectiveModelId,
      dimensions: this.dimensions,
      embeddings,
      degraded: null,
    };
  }
}
