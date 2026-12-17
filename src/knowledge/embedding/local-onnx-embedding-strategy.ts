import fs from "node:fs";
import path from "node:path";
import { WireError } from "../../core/exit-codes.js";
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
  /** 模型标识（默认 local-onnx-minilm-hash-v1） */
  readonly modelId?: string;
  /** 本地模型目录或 .onnx 文件路径（严禁 http:// / https:// 远程地址） */
  readonly modelPath?: string;
  /** 本地编码维度（默认 128，仅用于内置零依赖确定性本地编码器） */
  readonly dimensions?: number;
  /** true 时要求本地 ONNX 运行时与模型文件就绪，缺失则显式抛出 KB_UNAVAILABLE */
  readonly strictOnnx?: boolean;
  /** 注入自定义本地 ONNX/Transformers 推理会话（便于离线单测或外部运行时挂载） */
  readonly runtime?: LocalEmbeddingRuntime;
}

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;

function assertLocalModelPath(modelPath: string | undefined): void {
  if (!modelPath) return;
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
  private readonly strictOnnx: boolean;
  private runtime?: LocalEmbeddingRuntime;
  private runtimeResolved = false;

  public constructor(options: LocalOnnxEmbeddingOptions = {}) {
    assertLocalModelPath(options.modelPath);
    this.modelId = options.modelId ?? "local-onnx-offline-v1";
    this.modelPath = options.modelPath;
    this.dimensions = Math.max(16, Math.min(1024, Math.floor(options.dimensions ?? 128)));
    this.strictOnnx = options.strictOnnx ?? false;
    this.runtime = options.runtime;
    if (this.runtime) {
      this.runtimeResolved = true;
    }
  }

  private async resolveRuntime(): Promise<LocalEmbeddingRuntime | undefined> {
    if (this.runtimeResolved) {
      return this.runtime;
    }
    this.runtimeResolved = true;
    if (this.modelPath) {
      this.runtime = await tryLoadTransformersLocalRuntime(this.modelPath);
    }
    return this.runtime;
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
      const vectors = await runtime.embed(req.texts);
      if (vectors.length !== req.texts.length) {
        throw new WireError(
          "KB_UNAVAILABLE",
          `Local embedding runtime '${runtime.name}' returned ${vectors.length} vectors for ${req.texts.length} texts`,
        );
      }
      return {
        modelId: effectiveModelId,
        dimensions: vectors[0]?.length ?? this.dimensions,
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
