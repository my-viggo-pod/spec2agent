import fs from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../../core/exit-codes.js";
import { assertPluginsEnabled, validateStoreId } from "../../../core/plugin-guard.js";
import { assertWithinWorkdir } from "../../../core/workdir-guard.js";
import type { ChunkRecord, EmbeddingBatchResult } from "../../types.js";

/** 全局调优参数 output.engine_count = 9（WeKnora #9 九引擎向量驱动工厂） */
export const CANONICAL_OUTPUT_ENGINES = [
  "pgvector",
  "elasticsearch",
  "qdrant",
  "milvus",
  "weaviate",
  "doris",
  "sqlite",
  "tencentvdb",
  "opensearch",
] as const;

export type VectorOutputEngine = (typeof CANONICAL_OUTPUT_ENGINES)[number];

export const OUTPUT_ENGINE_COUNT = CANONICAL_OUTPUT_ENGINES.length;

export interface OutputWriteRequest {
  readonly storeId: string;
  readonly workdir: string;
  readonly outputDir: string;
  readonly chunks: readonly ChunkRecord[];
  readonly embeddingResult: EmbeddingBatchResult;
  readonly generation?: number;
  readonly usePlugins?: boolean;
}

export interface OutputWriteResult {
  readonly engine: VectorOutputEngine;
  readonly storeId: string;
  readonly generation: number;
  readonly recordCount: number;
  readonly writtenPath: string;
}

export interface VectorOutputDriver {
  readonly engine: VectorOutputEngine;
  readonly storeId: string;
  write(req: OutputWriteRequest): Promise<OutputWriteResult>;
  close?(): Promise<void> | void;
}

function assertValidGeneration(generation: number, context: string): number {
  if (!Number.isInteger(generation) || generation < 1) {
    throw new WireError(
      "INVALID_ARGUMENT",
      `Invalid generation '${String(generation)}' for ${context}; expected positive integer >= 1`,
    );
  }
  return generation;
}

/**
 * 通用离线引擎适配器：将 Chunk + 向量序列化为各向量引擎对应 schema 的本地导入包
 */
class StructuredEngineOutputDriver implements VectorOutputDriver {
  public readonly storeId: string;

  public constructor(
    public readonly engine: VectorOutputEngine,
    storeId: string,
  ) {
    this.storeId = validateStoreId(storeId);
  }

  public async write(req: OutputWriteRequest): Promise<OutputWriteResult> {
    if (req.usePlugins === false) {
      assertPluginsEnabled(false, `output-engine:${this.engine}`);
    }
    const safeStoreId = validateStoreId(req.storeId || this.storeId);
    const safeOut = assertWithinWorkdir(req.workdir, req.outputDir);
    await fs.mkdir(safeOut, { recursive: true });
    const records = req.chunks.map((c, idx) => ({
      id: c.id,
      engine: this.engine,
      storeId: safeStoreId,
      chunkType: c.chunkType,
      text: c.text,
      vector: req.embeddingResult.embeddings?.[idx] ?? null,
      metadata: {
        sourcePath: c.sourcePath,
        contentHash: c.contentHash,
        ...(c.endpoint ? { endpoint: c.endpoint } : {}),
        ...(c.hints ? { hints: c.hints } : {}),
      },
    }));

    // 对最终写入文件路径再次执行 --workdir / safeOut 边界与 symlink 校验
    const outPath = assertWithinWorkdir(
      safeOut,
      path.join(safeOut, `${this.engine}-${safeStoreId}.output.json`),
    );
    const payload = {
      schemaVersion: "1.0",
      engine: this.engine,
      storeId: safeStoreId,
      generation: req.generation ?? 1,
      degraded: req.embeddingResult.degraded,
      recordCount: records.length,
      records,
    };
    await fs.writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    return {
      engine: this.engine,
      storeId: safeStoreId,
      generation: req.generation ?? 1,
      recordCount: records.length,
      writtenPath: outPath,
    };
  }
}

export type DriverFactoryFn = (storeId: string) => VectorOutputDriver;

/**
 * O06 C3 九引擎输出目标驱动工厂（WeKnora #9 蓝本）
 */
export class OutputEngineFactory {
  private readonly factories = new Map<VectorOutputEngine, DriverFactoryFn>();

  public constructor() {
    for (const engine of CANONICAL_OUTPUT_ENGINES) {
      this.factories.set(engine, (storeId) => new StructuredEngineOutputDriver(engine, storeId));
    }
  }

  public listEngines(): readonly VectorOutputEngine[] {
    return [...this.factories.keys()];
  }

  public registerEngineFactory(engine: VectorOutputEngine, factory: DriverFactoryFn): void {
    this.factories.set(engine, factory);
  }

  public create(engine: string, storeId: string): VectorOutputDriver {
    if (!this.factories.has(engine as VectorOutputEngine)) {
      throw new WireError(
        "INVALID_ARGUMENT",
        `Unknown vector output engine '${engine}'. Supported (${OUTPUT_ENGINE_COUNT}): ${CANONICAL_OUTPUT_ENGINES.join(", ")}`,
      );
    }
    const safeStoreId = validateStoreId(storeId);
    return this.factories.get(engine as VectorOutputEngine)!(safeStoreId);
  }
}

interface RegistrySlot {
  driver: VectorOutputDriver;
  generation: number;
  consecutiveFailures: number;
  cooldownUntilMs: number;
}

/**
 * 驱动注册表（engine + storeId 键 + generation guard + 失败冷却，WeKnora #9 蓝本）
 */
export class OutputDriverRegistry {
  private readonly slots = new Map<string, RegistrySlot>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly nowMs: () => number;

  public constructor(
    private readonly factory = new OutputEngineFactory(),
    options: {
      readonly failureThreshold?: number;
      readonly cooldownMs?: number;
      readonly nowMs?: () => number;
    } = {},
  ) {
    this.failureThreshold = options.failureThreshold ?? 2;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  public registerDriver(driver: VectorOutputDriver, generation = 1): void {
    const safeStoreId = validateStoreId(driver.storeId);
    const key = `${driver.engine}:${safeStoreId}`;
    const validGen = assertValidGeneration(generation, `registerDriver('${key}')`);
    const existing = this.slots.get(key);
    if (existing && validGen < existing.generation) {
      throw new WireError(
        "INVALID_ARGUMENT",
        `Stale driver generation ${validGen} for '${key}' (current=${existing.generation})`,
      );
    }
    this.slots.set(key, {
      driver,
      generation: validGen,
      consecutiveFailures: 0,
      cooldownUntilMs: 0,
    });
  }

  public getOrCreate(engine: VectorOutputEngine, storeId: string): VectorOutputDriver {
    const safeStoreId = validateStoreId(storeId);
    const key = `${engine}:${safeStoreId}`;
    const existing = this.slots.get(key);
    if (existing) return existing.driver;
    const created = this.factory.create(engine, safeStoreId);
    this.slots.set(key, {
      driver: created,
      generation: 1,
      consecutiveFailures: 0,
      cooldownUntilMs: 0,
    });
    return created;
  }

  public async evict(engine: VectorOutputEngine, storeId: string): Promise<boolean> {
    const safeStoreId = validateStoreId(storeId);
    const key = `${engine}:${safeStoreId}`;
    const slot = this.slots.get(key);
    if (!slot) return false;
    this.slots.delete(key);
    await slot.driver.close?.();
    return true;
  }

  public async closeAll(): Promise<void> {
    const slots = [...this.slots.values()];
    this.slots.clear();
    for (const slot of slots) {
      await slot.driver.close?.();
    }
  }

  public async executeWrite(
    engine: VectorOutputEngine,
    req: OutputWriteRequest,
  ): Promise<OutputWriteResult> {
    if (req.usePlugins === false) {
      assertPluginsEnabled(false, `executeWrite:${engine}`);
    }
    const safeStoreId = validateStoreId(req.storeId);
    const key = `${engine}:${safeStoreId}`;
    let slot = this.slots.get(key);
    if (!slot) {
      this.getOrCreate(engine, safeStoreId);
      slot = this.slots.get(key)!;
    }

    const reqGen = assertValidGeneration(req.generation ?? slot.generation, `executeWrite('${key}')`);
    if (reqGen < slot.generation) {
      throw new WireError(
        "INVALID_ARGUMENT",
        `Rejected stale write generation ${reqGen} for '${key}' (current=${slot.generation})`,
      );
    }

    const now = this.nowMs();
    if (slot.cooldownUntilMs > now) {
      throw new WireError(
        "KB_UNAVAILABLE",
        `Output driver '${key}' is in failure cooldown for ${slot.cooldownUntilMs - now}ms`,
        { retryable: true, hint: "Wait for cooldown window to expire or inspect target engine health" },
      );
    }

    // 在 await write() 前原子预占代际，阻断并发低代际写入的 TOCTOU 竞态
    slot.generation = Math.max(slot.generation, reqGen);

    try {
      const res = await slot.driver.write({ ...req, storeId: safeStoreId, generation: reqGen });
      if (this.slots.get(key) === slot) {
        slot.consecutiveFailures = 0;
        slot.cooldownUntilMs = 0;
      }
      return res;
    } catch (err) {
      if (this.slots.get(key) === slot) {
        slot.consecutiveFailures += 1;
        if (slot.consecutiveFailures >= this.failureThreshold) {
          slot.cooldownUntilMs = this.nowMs() + this.cooldownMs;
        }
      }
      throw err;
    }
  }
}
