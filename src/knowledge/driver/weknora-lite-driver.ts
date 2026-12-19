import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../core/exit-codes.js";
import { readResponseTextBounded } from "../../core/network-guard.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import { computeContentHash } from "../../ir/hash.js";
import { buildSanitizedEnv } from "../../runtime/subprocess-runner.js";
import { validateChunkTypesForDomain } from "../types.js";
import type {
  SearchCandidate,
  SearchCandidatesResult,
  SearchRequest,
  ChunkingStrategy,
  EmbeddingStrategy,
  IngestDocumentInput,
  IngestResult,
  ProcessConfig,
  RagEngineDriver,
  SyncResult,
} from "../types.js";

export interface WeKnoraLiteDriverOptions {
  readonly baseUrl?: string;
  readonly binaryPath?: string;
  readonly workdir: string;
  readonly dataDir?: string;
  readonly port?: number;
  readonly apiToken?: string;
  readonly email?: string;
  readonly password?: string;
  readonly requestTimeoutMs?: number;
}

function assertLoopbackHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new WireError("INVALID_ARGUMENT", `Invalid WeKnora-lite URL '${rawUrl}'`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WireError("PERMISSION_DENIED", "Only http/https supported for WeKnora-lite");
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
    throw new WireError(
      "PERMISSION_DENIED",
      `WeKnoraLiteDriver personal mode restricts host to loopback (got '${host}')`,
    );
  }
  return parsed;
}

/**
 * 官方 WeKnora-lite (EDITION=lite, SQLite+sqlite-vec+FTS5) 受控驱动：
 * 既可直连已启动的 loopback WeKnora-lite 实例，也可按需托管子进程启停（SIGTERM -> SIGKILL）
 */
export class WeKnoraLiteDriver implements RagEngineDriver {
  public readonly id = "weknora-lite";
  private baseUrl: string;
  private readonly binaryPath?: string;
  private readonly workdir: string;
  private readonly dataDir: string;
  private readonly port: number;
  private token?: string;
  private readonly email: string;
  private readonly password: string;
  private readonly requestTimeoutMs: number;
  private childProcess?: ChildProcess;
  private readonly kbByDomain = new Map<string, string>();
  private readonly docProcessConfig = new Map<string, ProcessConfig>();

  public constructor(options: WeKnoraLiteDriverOptions) {
    this.workdir = options.workdir;
    this.port = options.port ?? 18910;
    this.baseUrl = options.baseUrl
      ? assertLoopbackHttpUrl(options.baseUrl).origin
      : `http://127.0.0.1:${this.port}`;
    this.binaryPath = options.binaryPath;
    this.dataDir = assertWithinWorkdir(
      options.workdir,
      options.dataDir ?? path.join(options.workdir, ".apiforge-weknora"),
    );
    this.token = options.apiToken;
    this.email = options.email ?? "apiforge@localhost";
    this.password = options.password ?? "";
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
  }

  /** 为当前数据目录加载或生成独立随机密钥（0600 权限），避免硬编码静态 JWT/AES/密码 */
  private async resolveLocalSecrets(): Promise<{
    jwtSecret: string;
    aesKey: string;
    password: string;
  }> {
    const secretFile = path.join(this.dataDir, ".secrets.json");
    try {
      const raw = await fsp.readFile(secretFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<{
        jwtSecret: string;
        aesKey: string;
        password: string;
      }>;
      if (parsed.jwtSecret && parsed.aesKey && parsed.password) {
        return {
          jwtSecret: parsed.jwtSecret,
          aesKey: parsed.aesKey,
          password: this.password || parsed.password,
        };
      }
    } catch {
      // 首次初始化时生成随机密钥
    }
    await fsp.mkdir(this.dataDir, { recursive: true });
    const generated = {
      jwtSecret: randomBytes(32).toString("hex"),
      aesKey: randomBytes(16).toString("hex"),
      password: this.password || `Af!${randomBytes(16).toString("hex")}`,
    };
    await fsp.writeFile(secretFile, `${JSON.stringify(generated)}\n`, { mode: 0o600 });
    return generated;
  }

  private async ensureServerAndToken(): Promise<string> {
    const secrets = await this.resolveLocalSecrets();
    if (!this.childProcess && this.binaryPath && !this.token) {
      await this.startManagedProcess(secrets);
    }
    if (this.token) return this.token;

    const effectivePassword = this.password || secrets.password;
    // 尝试 register（幂等最佳努力）后 login 获取 Bearer token；若 login 也失败则附带 register 诊断根因
    let registerErr: unknown;
    try {
      await this.requestJson("POST", "/api/v1/auth/register", {
        username: "apiforge-lite",
        email: this.email,
        password: effectivePassword,
      });
    } catch (err) {
      registerErr = err;
    }

    let loginRes: { token?: string; data?: { token?: string } };
    try {
      loginRes = (await this.requestJson("POST", "/api/v1/auth/login", {
        email: this.email,
        password: effectivePassword,
      })) as { token?: string; data?: { token?: string } };
    } catch (loginErr) {
      if (registerErr) {
        const regMsg = registerErr instanceof Error ? registerErr.message : String(registerErr);
        const loginMsg = loginErr instanceof Error ? loginErr.message : String(loginErr);
        throw new WireError(
          "KB_UNAVAILABLE",
          `WeKnora-lite auth failed (login: ${loginMsg}; register: ${regMsg})`,
          { cause: loginErr },
        );
      }
      throw loginErr;
    }

    const token = loginRes.token ?? loginRes.data?.token;
    if (!token) {
      throw new WireError(
        "KB_UNAVAILABLE",
        "Failed to obtain auth token from WeKnora-lite",
      );
    }
    this.token = token;
    return token;
  }

  private async startManagedProcess(secrets: {
    jwtSecret: string;
    aesKey: string;
  }): Promise<void> {
    if (!this.binaryPath) return;
    await fsp.mkdir(path.join(this.dataDir, "files"), { recursive: true });
    const env = buildSanitizedEnv(["PATH", "LANG", "LC_ALL"], {
      ENV_FILE: "",
      REDIS_ADDR: "",
      GIN_MODE: "release",
      SERVER_HOST: "127.0.0.1",
      SERVER_PORT: String(this.port),
      DB_DRIVER: "sqlite",
      DB_PATH: path.join(this.dataDir, "weknora.db"),
      RETRIEVE_DRIVER: "sqlite",
      STORAGE_TYPE: "local",
      LOCAL_STORAGE_BASE_DIR: path.join(this.dataDir, "files"),
      STREAM_MANAGER_TYPE: "memory",
      JWT_SECRET: secrets.jwtSecret,
      SYSTEM_AES_KEY: secrets.aesKey,
      NEO4J_ENABLE: "false",
      ENABLE_GRAPH_RAG: "false",
      WEKNORA_SANDBOX_MODE: "disabled",
    });

    let spawnError: Error | undefined;
    let exitedEarly = false;
    // 使用 stdio: "ignore" 防止未消费管道填满 64KiB 导致子进程死锁
    const child = spawn(this.binaryPath, [], {
      cwd: this.dataDir,
      env,
      stdio: "ignore",
      detached: process.platform !== "win32",
    });
    this.childProcess = child;
    child.on("error", (err) => {
      spawnError = err;
    });
    child.on("exit", () => {
      exitedEarly = true;
    });

    const deadline = Date.now() + 15_000;
    let lastHealthError = "no response yet";
    while (Date.now() < deadline) {
      if (spawnError) {
        await this.close();
        throw new WireError(
          "KB_UNAVAILABLE",
          `Failed to spawn WeKnora-lite binary: ${spawnError.message}`,
        );
      }
      if (exitedEarly) {
        await this.close();
        throw new WireError(
          "KB_UNAVAILABLE",
          "WeKnora-lite process exited before health endpoint became ready",
        );
      }
      try {
        const res = await fetch(`${this.baseUrl}/api/v1/system/info`, {
          redirect: "error",
          signal: AbortSignal.timeout(1_000),
        });
        if (res.ok) return;
        lastHealthError = `HTTP ${res.status}`;
      } catch (err) {
        lastHealthError = err instanceof Error ? err.message : String(err);
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    // 启动超时必须立即回收已拉起的 detached 子进程，避免孤儿进程泄漏
    await this.close();
    throw new WireError(
      "KB_UNAVAILABLE",
      `Timed out waiting for WeKnora-lite health endpoint at ${this.baseUrl} (last error: ${lastHealthError})`,
    );
  }

  private async requestJson(
    method: string,
    route: string,
    body?: unknown,
    token?: string,
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    timer.unref?.();
    try {
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const res = await fetch(`${this.baseUrl}${route}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: "error",
        signal: controller.signal,
      });
      const text = await readResponseTextBounded(res, 16 * 1024 * 1024);
      if (!res.ok) {
        throw new WireError(
          "KB_UNAVAILABLE",
          `WeKnora-lite ${method} ${route} failed (${res.status}): ${text.slice(0, 200)}`,
        );
      }
      return text ? JSON.parse(text) : {};
    } catch (err) {
      if (err instanceof WireError) throw err;
      throw new WireError(
        "KB_UNAVAILABLE",
        `WeKnora-lite request failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async ensureDomainKb(
    domain: string,
    token: string,
    embeddingModelId?: string,
  ): Promise<string> {
    const cached = this.kbByDomain.get(domain);
    if (cached) return cached;

    const listRes = (await this.requestJson(
      "GET",
      "/api/v1/knowledge-bases",
      undefined,
      token,
    )) as { data?: Array<{ id?: string; name?: string }> };

    const targetName = `apiforge-${domain}`;
    const found = listRes.data?.find((kb) => kb.name === targetName);
    if (found?.id) {
      this.kbByDomain.set(domain, found.id);
      return found.id;
    }

    const createRes = (await this.requestJson(
      "POST",
      "/api/v1/knowledge-bases",
      {
        name: targetName,
        description: `ApiForge domain=${domain}`,
        ...(embeddingModelId ? { embedding_model_id: embeddingModelId } : {}),
      },
      token,
    )) as { data?: { id?: string } };

    const kbId = createRes.data?.id;
    if (!kbId) {
      throw new WireError("KB_UNAVAILABLE", "WeKnora-lite KB creation returned no id");
    }
    this.kbByDomain.set(domain, kbId);
    return kbId;
  }

  public async ingest(
    input: IngestDocumentInput,
    embeddingStrategy: EmbeddingStrategy,
    chunker: ChunkingStrategy,
  ): Promise<IngestResult> {
    validateChunkTypesForDomain(input.domain, input.processConfig.chunkTypes);
    const token = await this.ensureServerAndToken();
    const kbId = await this.ensureDomainKb(
      input.domain,
      token,
      input.processConfig.embeddingModelId,
    );

    const contentHash = computeContentHash(input.rawContent);
    const splitOut = chunker.splitWithDiagnostics(input.rawContent, input.sourcePath, {
      domain: input.domain,
      strategy: input.processConfig.strategy,
      parentChild: input.processConfig.parentChild,
      withRetrievalHints: input.processConfig.withRetrievalHints ?? true,
    });

    // 若本地预检嵌入不可用则标注 bm25，但不阻塞 WeKnora-lite 入库提交
    const embProbe = await embeddingStrategy.embedBatch({
      texts: splitOut.chunks.slice(0, 1).map((c) => c.text),
      ...(input.processConfig.embeddingModelId
        ? { modelId: input.processConfig.embeddingModelId }
        : {}),
    });

    const uploadRes = (await this.requestJson(
      "POST",
      `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}/knowledge/manual`,
      {
        title: path.basename(input.sourcePath),
        content_hash: contentHash,
        process_config: input.processConfig,
        chunks: splitOut.chunks.map((c) => ({
          content: c.text,
          chunk_index: c.chunkIndex,
          metadata: {
            chunkType: c.chunkType,
            contentHash: c.contentHash,
            ...(c.hints ? { hints: c.hints } : {}),
          },
        })),
      },
      token,
    )) as {
      data?: {
        id?: string;
        parse_status?: string;
        deduplicated?: boolean;
      };
    };

    const docId =
      uploadRes.data?.id ??
      `wk-${input.domain}-${contentHash.slice("sha256:".length, "sha256:".length + 12)}`;
    this.docProcessConfig.set(docId, input.processConfig);

    return {
      docId,
      kbId,
      domain: input.domain,
      contentHash,
      parseStatus: (uploadRes.data?.parse_status as IngestResult["parseStatus"]) ?? "indexed",
      chunkCount: splitOut.chunks.length,
      deduplicated: uploadRes.data?.deduplicated ?? false,
      reparsed: false,
      processConfig: input.processConfig,
      degraded: embProbe.degraded,
      ...(embProbe.degradedReason !== undefined
        ? { degradedReason: embProbe.degradedReason }
        : {}),
    };
  }

  public async reparse(
    docId: string,
    _embeddingStrategy: EmbeddingStrategy,
    _chunker: ChunkingStrategy,
  ): Promise<IngestResult> {
    const token = await this.ensureServerAndToken();
    const inherited = this.docProcessConfig.get(docId) ?? {};
    const res = (await this.requestJson(
      "POST",
      `/api/v1/knowledge/${encodeURIComponent(docId)}/reparse`,
      { process_config: inherited },
      token,
    )) as {
      data?: {
        id?: string;
        kb_id?: string;
        domain?: string;
        content_hash?: string;
        parse_status?: string;
        chunk_count?: number;
        process_config?: ProcessConfig;
      };
    };

    return {
      docId: res.data?.id ?? docId,
      kbId: res.data?.kb_id ?? "kb-default",
      domain: res.data?.domain ?? "api",
      contentHash: res.data?.content_hash ?? "sha256:unknown",
      parseStatus: (res.data?.parse_status as IngestResult["parseStatus"]) ?? "indexed",
      chunkCount: res.data?.chunk_count ?? 0,
      deduplicated: false,
      reparsed: true,
      processConfig: res.data?.process_config ?? inherited,
      degraded: null,
    };
  }

  public async sync(
    domain: string,
    targetDir: string,
    sinceCursor?: string,
  ): Promise<SyncResult> {
    const token = await this.ensureServerAndToken();
    const safeTarget = assertWithinWorkdir(this.workdir, targetDir);
    await fsp.mkdir(safeTarget, { recursive: true });

    const kbId = await this.ensureDomainKb(domain, token);
    const query = sinceCursor
      ? `?since=${encodeURIComponent(sinceCursor)}`
      : "";
    const res = (await this.requestJson(
      "GET",
      `/api/v1/knowledge-bases/${kbId}/sync${query}`,
      undefined,
      token,
    )) as {
      data?: {
        added?: number;
        updated?: number;
        invalidated?: number;
        cursor?: string;
        degraded?: "bm25" | null;
        chunks?: readonly unknown[];
      };
    };

    const chunks = res.data?.chunks ?? [];
    await fsp.writeFile(
      path.join(safeTarget, "sync-chunks.jsonl"),
      chunks.map((c) => JSON.stringify(c)).join("\n") + (chunks.length > 0 ? "\n" : ""),
      "utf8",
    );

    const cursor = res.data?.cursor ?? sinceCursor ?? "0";
    const degraded = res.data?.degraded ?? null;
    await fsp.writeFile(
      path.join(safeTarget, "sync-manifest.json"),
      `${JSON.stringify({ schemaVersion: "1.0", domain, cursor, degraded }, null, 2)}\n`,
      "utf8",
    );

    return {
      domain,
      targetDir: safeTarget,
      added: res.data?.added ?? 0,
      updated: res.data?.updated ?? 0,
      invalidated: res.data?.invalidated ?? 0,
      cursor,
      degraded,
    };
  }

  public async searchCandidates(req: SearchRequest): Promise<SearchCandidatesResult> {
    const token = await this.ensureServerAndToken();
    const listRes = (await this.requestJson(
      "GET",
      "/api/v1/knowledge-bases",
      undefined,
      token,
    )) as { data?: Array<{ id?: string; name?: string }> };
    const kb = listRes.data?.find((k) => k.name === `apiforge-${req.domain}`);
    if (!kb?.id) {
      throw new WireError(
        "KB_UNAVAILABLE",
        `Knowledge base for domain '${req.domain}' not found in WeKnora-lite`,
        { retryable: true },
      );
    }
    const res = (await this.requestJson(
      "POST",
      "/api/v1/knowledge-search",
      { query: req.query, knowledge_base_id: kb.id },
      token,
    )) as {
      data?: Array<{
        id?: string;
        content?: string;
        knowledge_id?: string;
        knowledge_filename?: string;
        knowledge_title?: string;
        chunk_index?: number;
        chunk_type?: string;
        score?: number;
        match_type?: string;
      }>;
    };
    const rows = res.data ?? [];
    let vectorAvailable = false;
    const fused: SearchCandidate[] = [];
    for (const r of rows) {
      if (!r.id || typeof r.content !== "string") continue;
      const mt = (r.match_type ?? "").toLowerCase();
      if (mt.includes("vector") || mt.includes("embedding")) vectorAvailable = true;
      const chunkType = r.chunk_type ?? "doc";
      if (req.chunkTypes && req.chunkTypes.length > 0 && !req.chunkTypes.some((t) => t === chunkType)) {
        continue;
      }
      fused.push({
        chunkId: r.id,
        docId: r.knowledge_id ?? "unknown",
        domain: req.domain,
        chunkType,
        text: r.content,
        sourcePath: r.knowledge_filename ?? r.knowledge_title ?? "unknown",
        ...(r.chunk_index !== undefined ? { pageOrLineRef: `chunk-${r.chunk_index}` } : {}),
        rawScore: r.score ?? 0,
      });
    }
    fused.sort((a, b) => b.rawScore - a.rawScore);
    return { keyword: [], vector: [], fused, vectorAvailable };
  }

  public async close(): Promise<void> {
    const child = this.childProcess;
    if (!child) return;
    this.childProcess = undefined;
    try {
      if (process.platform !== "win32" && child.pid) {
        process.kill(-child.pid, "SIGTERM");
      } else {
        child.kill("SIGTERM");
      }
    } catch {
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          if (process.platform !== "win32" && child.pid) {
            process.kill(-child.pid, "SIGKILL");
          } else {
            child.kill("SIGKILL");
          }
        } catch {
          // 忽略已退出
        }
        resolve();
      }, 2_000);
      timer.unref?.();
      child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
