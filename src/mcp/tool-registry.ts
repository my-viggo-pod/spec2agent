import { CORE_CLI_TOOL_BY_MCP_NAME } from "../core/cli-tool-catalog.js";
import { WireError } from "../core/exit-codes.js";

export interface SelfMcpToolSpec {
  readonly name: string;
  readonly cliCommand: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, Record<string, unknown>>>;
    readonly required?: readonly string[];
  };
  readonly toArgv: (args: Readonly<Record<string, unknown>>) => string[];
}

function pushOpt(argv: string[], flag: string, val: unknown): void {
  if (val === undefined || val === null || val === "") return;
  // 统一采用 --flag=value 编码，避免参数值本身（如 "--" / "--dry-run"）被全局标志解析器误判为独立 flag
  argv.push(`${flag}=${String(val)}`);
}

function pushBool(argv: string[], flag: string, val: unknown): void {
  if (val === true) argv.push(flag);
}

function catalogDescription(mcpToolName: string): string {
  return CORE_CLI_TOOL_BY_MCP_NAME.get(mcpToolName)!.description;
}

/**
 * Spec2Agent 自身 MCP Server 完整 13 工具注册表（严格 1:1 映射 CLI 命令，与 CORE_CLI_TOOL_CATALOG 共享单一真值）
 */
export const SELF_MCP_TOOLS: readonly SelfMcpToolSpec[] = [
  {
    name: "spec2agent_parse",
    cliCommand: "parse",
    description: catalogDescription("spec2agent_parse"),
    inputSchema: {
      type: "object",
      properties: {
        input: { type: "string", description: "Local file path inside workdir" },
        url: { type: "string", description: "Remote http(s) page or YouTube URL" },
        emit: { type: "string", enum: ["markdown", "ir", "openapi"] },
        ocr: { type: "string", enum: ["auto", "force", "off"] },
        output: { type: "string", description: "Optional output directory inside workdir" },
        preferEngine: { type: "string" },
        enhance: { type: "boolean" },
      },
    },
    toArgv: (a) => {
      const argv = ["parse"];
      pushOpt(argv, "--input", a.input);
      pushOpt(argv, "--url", a.url);
      pushOpt(argv, "--emit", a.emit);
      pushOpt(argv, "--ocr", a.ocr);
      pushOpt(argv, "--output", a.output);
      pushOpt(argv, "--prefer-engine", a.preferEngine);
      pushBool(argv, "--enhance", a.enhance);
      return argv;
    },
  },
  {
    name: "spec2agent_read_code",
    cliCommand: "read-code",
    description: catalogDescription("spec2agent_read_code"),
    inputSchema: {
      type: "object",
      required: ["entry"],
      properties: {
        entry: { type: "string", description: "Entry file or directory inside workdir" },
        lang: { type: "string", enum: ["ts", "js", "python", "go", "auto", "other"] },
        emit: { type: "string", enum: ["openapi", "md", "all"] },
        withCallGraph: { type: "boolean" },
        withMindmap: { type: "boolean" },
        docSpec: { type: "string", description: "Optional OpenAPI doc spec inside workdir to fuse with code AST" },
        out: { type: "string" },
        outDir: { type: "string" },
      },
    },
    toArgv: (a) => {
      const argv = ["read-code"];
      pushOpt(argv, "--entry", a.entry);
      pushOpt(argv, "--lang", a.lang);
      pushOpt(argv, "--emit", a.emit);
      pushBool(argv, "--with-call-graph", a.withCallGraph);
      pushBool(argv, "--with-mindmap", a.withMindmap);
      pushOpt(argv, "--doc-spec", a.docSpec);
      pushOpt(argv, "--out", a.out);
      pushOpt(argv, "--out-dir", a.outDir);
      return argv;
    },
  },
  {
    name: "spec2agent_export_rag",
    cliCommand: "export-rag",
    description: catalogDescription("spec2agent_export_rag"),
    inputSchema: {
      type: "object",
      required: ["input", "output"],
      properties: {
        input: { type: "string" },
        output: { type: "string" },
        emit: { type: "string", enum: ["chroma", "jsonl", "both"] },
        domain: { type: "string", enum: ["api", "design", "intel"] },
        chunker: { type: "string", enum: ["adaptive", "module"] },
        embeddingEngine: { type: "string", enum: ["auto", "noop", "loopback", "local-onnx"] },
        parentChild: { type: "boolean" },
        withRetrievalHints: { type: "boolean" },
      },
    },
    toArgv: (a) => {
      const argv = ["export-rag"];
      pushOpt(argv, "--input", a.input);
      pushOpt(argv, "--output", a.output);
      pushOpt(argv, "--emit", a.emit);
      pushOpt(argv, "--domain", a.domain);
      pushOpt(argv, "--chunker", a.chunker);
      pushOpt(argv, "--embedding-engine", a.embeddingEngine);
      pushBool(argv, "--parent-child", a.parentChild);
      pushBool(argv, "--with-retrieval-hints", a.withRetrievalHints);
      return argv;
    },
  },
  {
    name: "spec2agent_ingest",
    cliCommand: "ingest",
    description: catalogDescription("spec2agent_ingest"),
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "Source document/spec path inside workdir" },
        domain: { type: "string", enum: ["api", "design", "intel"] },
        chunkTypes: { type: "array", items: { type: "string" } },
        embedding: { type: "string" },
        embeddingUrl: { type: "string" },
        embeddingEngine: { type: "string", enum: ["auto", "noop", "loopback", "local-onnx"] },
        chunker: { type: "string", enum: ["adaptive", "module"] },
        reparse: { type: "string", description: "Existing docId to reparse" },
        driver: { type: "string", enum: ["auto", "weknora-lite", "local-sqlite"] },
        db: { type: "string" },
        recallDataset: { type: "string" },
        parentChild: { type: "boolean" },
      },
    },
    toArgv: (a) => {
      const argv = ["ingest"];
      pushOpt(argv, "--source", a.source);
      pushOpt(argv, "--domain", a.domain);
      if (Array.isArray(a.chunkTypes) && a.chunkTypes.length > 0) {
        argv.push(`--chunk-types=${a.chunkTypes.map(String).join(",")}`);
      }
      pushOpt(argv, "--embedding", a.embedding);
      pushOpt(argv, "--embedding-url", a.embeddingUrl);
      pushOpt(argv, "--embedding-engine", a.embeddingEngine);
      pushOpt(argv, "--chunker", a.chunker);
      pushOpt(argv, "--reparse", a.reparse);
      pushOpt(argv, "--driver", a.driver);
      pushOpt(argv, "--db", a.db);
      pushOpt(argv, "--recall-dataset", a.recallDataset);
      pushBool(argv, "--parent-child", a.parentChild);
      return argv;
    },
  },
  {
    name: "spec2agent_kb_query",
    cliCommand: "kb query",
    description: catalogDescription("spec2agent_kb_query"),
    inputSchema: {
      type: "object",
      required: ["q"],
      properties: {
        q: { type: "string" },
        domain: { type: "string", enum: ["api", "design", "intel"] },
        chunkTypes: { type: "array", items: { type: "string" } },
        topK: { type: "integer" },
        driver: { type: "string", enum: ["auto", "weknora-lite", "local-sqlite"] },
        db: { type: "string" },
        embedding: { type: "string" },
        embeddingUrl: { type: "string" },
        embeddingEngine: { type: "string", enum: ["auto", "noop", "loopback", "local-onnx"] },
        retrieval: { type: "string", enum: ["rrf", "planned", "bm25-memory"] },
      },
    },
    toArgv: (a) => {
      const argv = ["kb", "query"];
      pushOpt(argv, "--q", a.q);
      pushOpt(argv, "--domain", a.domain);
      if (Array.isArray(a.chunkTypes) && a.chunkTypes.length > 0) {
        argv.push(`--chunk-types=${a.chunkTypes.map(String).join(",")}`);
      }
      pushOpt(argv, "--top-k", a.topK);
      pushOpt(argv, "--driver", a.driver);
      pushOpt(argv, "--db", a.db);
      pushOpt(argv, "--embedding", a.embedding);
      pushOpt(argv, "--embedding-url", a.embeddingUrl);
      pushOpt(argv, "--embedding-engine", a.embeddingEngine);
      pushOpt(argv, "--retrieval", a.retrieval);
      return argv;
    },
  },
  {
    name: "spec2agent_kb_sync",
    cliCommand: "kb sync",
    description: catalogDescription("spec2agent_kb_sync"),
    inputSchema: {
      type: "object",
      required: ["target"],
      properties: {
        target: { type: "string", description: "Target directory inside workdir" },
        domain: { type: "string", enum: ["api", "design", "intel"] },
        since: { type: "string", description: "Optional incremental sync cursor" },
        driver: { type: "string", enum: ["auto", "weknora-lite", "local-sqlite"] },
        db: { type: "string" },
      },
    },
    toArgv: (a) => {
      const argv = ["kb", "sync"];
      pushOpt(argv, "--target", a.target);
      pushOpt(argv, "--domain", a.domain);
      pushOpt(argv, "--since", a.since);
      pushOpt(argv, "--driver", a.driver);
      pushOpt(argv, "--db", a.db);
      return argv;
    },
  },
  {
    name: "spec2agent_kb_recall_test",
    cliCommand: "kb recall-test",
    description: catalogDescription("spec2agent_kb_recall_test"),
    inputSchema: {
      type: "object",
      required: ["dataset"],
      properties: {
        dataset: { type: "string", description: "QA dataset JSONL path inside workdir" },
        domain: { type: "string", enum: ["api", "design", "intel"] },
        topK: { type: "integer" },
        driver: { type: "string", enum: ["auto", "weknora-lite", "local-sqlite"] },
        db: { type: "string" },
        embedding: { type: "string" },
        embeddingUrl: { type: "string" },
        embeddingEngine: { type: "string", enum: ["auto", "noop", "loopback", "local-onnx"] },
        chunker: { type: "string", enum: ["adaptive", "module"] },
        withAttribution: { type: "boolean" },
      },
    },
    toArgv: (a) => {
      const argv = ["kb", "recall-test"];
      pushOpt(argv, "--dataset", a.dataset);
      pushOpt(argv, "--domain", a.domain);
      pushOpt(argv, "--top-k", a.topK);
      pushOpt(argv, "--driver", a.driver);
      pushOpt(argv, "--db", a.db);
      pushOpt(argv, "--embedding", a.embedding);
      pushOpt(argv, "--embedding-url", a.embeddingUrl);
      pushOpt(argv, "--embedding-engine", a.embeddingEngine);
      pushOpt(argv, "--chunker", a.chunker);
      pushBool(argv, "--with-attribution", a.withAttribution);
      return argv;
    },
  },
  {
    name: "spec2agent_gen_mock",
    cliCommand: "gen-mock",
    description: catalogDescription("spec2agent_gen_mock"),
    inputSchema: {
      type: "object",
      required: ["input"],
      properties: {
        input: { type: "string" },
        output: { type: "string" },
        strategy: { type: "string", enum: ["default", "semantic"] },
        enhance: { type: "boolean" },
      },
    },
    toArgv: (a) => {
      const argv = ["gen-mock"];
      pushOpt(argv, "--input", a.input);
      pushOpt(argv, "--output", a.output);
      pushOpt(argv, "--strategy", a.strategy);
      pushBool(argv, "--enhance", a.enhance);
      return argv;
    },
  },
  {
    name: "spec2agent_gen_eval",
    cliCommand: "gen-eval",
    description: catalogDescription("spec2agent_gen_eval"),
    inputSchema: {
      type: "object",
      required: ["input", "output"],
      properties: {
        input: { type: "string" },
        output: { type: "string" },
        target: { type: "string", enum: ["mock", "live"] },
        baseUrl: { type: "string" },
        runSmoke: { type: "boolean" },
        gateMode: { type: "string", enum: ["off", "smoke"] },
        maxRetries: { type: "integer" },
      },
    },
    toArgv: (a) => {
      const argv = ["gen-eval"];
      pushOpt(argv, "--input", a.input);
      pushOpt(argv, "--output", a.output);
      pushOpt(argv, "--target", a.target);
      pushOpt(argv, "--base-url", a.baseUrl);
      pushBool(argv, "--run-smoke", a.runSmoke);
      pushOpt(argv, "--gate-mode", a.gateMode);
      pushOpt(argv, "--max-retries", a.maxRetries);
      return argv;
    },
  },
  {
    name: "spec2agent_preview",
    cliCommand: "preview",
    description: catalogDescription("spec2agent_preview"),
    inputSchema: {
      type: "object",
      required: ["input"],
      properties: {
        input: { type: "string" },
        codeSpec: { type: "string", description: "Optional code-extracted OpenAPI spec to fuse with input doc spec" },
        output: { type: "string" },
        category: { type: "string" },
        mindmap: { type: "string", description: "Optional mindmap.json path inside workdir" },
        evalSummary: { type: "string", description: "Optional eval summary JSON path inside workdir" },
        renderer: { type: "string", enum: ["scalar", "basic"] },
        lang: { type: "string", enum: ["zh", "en"] },
      },
    },
    toArgv: (a) => {
      const argv = ["preview"];
      pushOpt(argv, "--input", a.input);
      pushOpt(argv, "--code-spec", a.codeSpec);
      pushOpt(argv, "--output", a.output);
      pushOpt(argv, "--category", a.category);
      pushOpt(argv, "--mindmap", a.mindmap);
      pushOpt(argv, "--eval-summary", a.evalSummary);
      pushOpt(argv, "--renderer", a.renderer);
      pushOpt(argv, "--lang", a.lang);
      return argv;
    },
  },
  {
    name: "spec2agent_package",
    cliCommand: "package",
    description: catalogDescription("spec2agent_package"),
    inputSchema: {
      type: "object",
      required: ["input", "output"],
      properties: {
        input: { type: "string" },
        output: { type: "string" },
        name: { type: "string" },
        baseUrl: { type: "string" },
        template: { type: "string", enum: ["anthropic", "enterprise"] },
        clients: {
          type: "array",
          items: {
            type: "string",
            enum: ["claude", "vscode", "cursor", "codex", "dify", "github", "all"],
          },
        },
        mcpGenerator: { type: "string", enum: ["builtin", "openapi-mcp-generator"] },
        skill: { type: "boolean" },
        mcp: { type: "boolean" },
      },
    },
    toArgv: (a) => {
      const argv = ["package"];
      pushOpt(argv, "--input", a.input);
      pushOpt(argv, "--output", a.output);
      pushOpt(argv, "--name", a.name);
      pushOpt(argv, "--base-url", a.baseUrl);
      pushOpt(argv, "--template", a.template);
      if (Array.isArray(a.clients) && a.clients.length > 0) {
        argv.push(`--clients=${a.clients.map(String).join(",")}`);
      }
      pushOpt(argv, "--mcp-generator", a.mcpGenerator);
      pushBool(argv, "--skill", a.skill);
      pushBool(argv, "--mcp", a.mcp);
      return argv;
    },
  },
  {
    name: "spec2agent_lint",
    cliCommand: "lint",
    description: catalogDescription("spec2agent_lint"),
    inputSchema: {
      type: "object",
      required: ["input"],
      properties: {
        input: { type: "string", description: "Path to OpenAPI / ApiSpecIR file inside workdir" },
        engine: { type: "string", enum: ["auto", "redocly", "builtin"], description: "Lint engine selection" },
        strict: { type: "boolean", description: "Treat lint warnings as gate-blocking errors" },
        timeoutMs: { type: "integer", description: "Optional lint subprocess timeout in milliseconds" },
      },
    },
    toArgv: (a) => {
      const argv = ["lint"];
      pushOpt(argv, "--input", a.input);
      pushOpt(argv, "--engine", a.engine);
      pushBool(argv, "--strict", a.strict);
      pushOpt(argv, "--timeout-ms", a.timeoutMs);
      return argv;
    },
  },
  {
    name: "spec2agent_doctor",
    cliCommand: "doctor",
    description: catalogDescription("spec2agent_doctor"),
    inputSchema: {
      type: "object",
      properties: {
        strict: { type: "boolean", description: "Fail with non-zero exit code if any required or optional check is unhealthy" },
      },
    },
    toArgv: (a) => {
      const argv = ["doctor"];
      pushBool(argv, "--strict", a.strict);
      return argv;
    },
  },
];

export const SELF_MCP_TOOL_BY_NAME: ReadonlyMap<string, SelfMcpToolSpec> = new Map(
  SELF_MCP_TOOLS.map((t) => [t.name, t]),
);

export function searchSelfMcpTools(
  query?: string,
  limit = SELF_MCP_TOOLS.length,
): readonly SelfMcpToolSpec[] {
  const maxItems = Number.isInteger(limit) && limit > 0 ? limit : SELF_MCP_TOOLS.length;
  const trimmed = query?.trim().toLowerCase() ?? "";
  if (!trimmed) {
    return SELF_MCP_TOOLS.slice(0, maxItems);
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return SELF_MCP_TOOLS.filter((tool) => {
    const haystack = `${tool.name} ${tool.cliCommand} ${tool.description}`.toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  }).slice(0, maxItems);
}

/**
 * 在进入 CLI 参数转换前对 MCP 工具入参执行严格 inputSchema 运行时校验：
 * 校验对象类型、拒绝未声明字段、校验必填项、基本类型、数组元素类型及 enum 枚举。
 */
function assertMcpObjectArgs(toolName: string, rawArgs: unknown): Record<string, unknown> {
  const normalized = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  if (typeof normalized !== "object" || Array.isArray(normalized)) {
    throw new WireError("INVALID_ARGUMENT", `Tool '${toolName}' arguments must be a JSON object`);
  }
  return normalized as Record<string, unknown>;
}

function assertKnownAndRequiredArgs(
  toolName: string,
  args: Record<string, unknown>,
  props: Readonly<Record<string, Record<string, unknown>>>,
  required?: readonly string[],
): void {
  for (const key of Object.keys(args)) {
    if (!Object.prototype.hasOwnProperty.call(props, key)) {
      throw new WireError("INVALID_ARGUMENT", `Unknown argument '${key}' for MCP tool '${toolName}'`);
    }
  }
  for (const reqKey of required ?? []) {
    const val = args[reqKey];
    if (val === undefined || val === null || (typeof val === "string" && val.trim() === "")) {
      throw new WireError("INVALID_ARGUMENT", `Missing required argument '${reqKey}' for MCP tool '${toolName}'`);
    }
  }
}

function validateArrayArgument(
  toolName: string,
  key: string,
  val: unknown,
  itemSchema: Record<string, unknown> | undefined,
): void {
  if (!Array.isArray(val)) {
    throw new WireError("INVALID_ARGUMENT", `Argument '${key}' for MCP tool '${toolName}' must be an array`);
  }
  if (!itemSchema) return;
  for (const item of val) {
    if (itemSchema.type === "string" && typeof item !== "string") {
      throw new WireError("INVALID_ARGUMENT", `Array item in '${key}' for MCP tool '${toolName}' must be a string`);
    }
    if (Array.isArray(itemSchema.enum) && !itemSchema.enum.includes(item)) {
      throw new WireError(
        "INVALID_ARGUMENT",
        `Invalid item '${String(item)}' in '${key}' for MCP tool '${toolName}' (allowed: ${itemSchema.enum.join(", ")})`,
      );
    }
  }
}

function validateMcpPropertyValue(
  toolName: string,
  key: string,
  val: unknown,
  schema: Record<string, unknown> | undefined,
): void {
  const expectedType = schema?.type;
  if (expectedType === "string" && typeof val !== "string") {
    throw new WireError("INVALID_ARGUMENT", `Argument '${key}' for MCP tool '${toolName}' must be a string`);
  }
  if (expectedType === "boolean" && typeof val !== "boolean") {
    throw new WireError("INVALID_ARGUMENT", `Argument '${key}' for MCP tool '${toolName}' must be a boolean`);
  }
  if (expectedType === "integer" && (typeof val !== "number" || !Number.isInteger(val))) {
    throw new WireError("INVALID_ARGUMENT", `Argument '${key}' for MCP tool '${toolName}' must be an integer`);
  }
  if (expectedType === "number" && (typeof val !== "number" || !Number.isFinite(val))) {
    throw new WireError("INVALID_ARGUMENT", `Argument '${key}' for MCP tool '${toolName}' must be a finite number`);
  }
  if (expectedType === "array") {
    validateArrayArgument(toolName, key, val, schema?.items as Record<string, unknown> | undefined);
  }
  if (Array.isArray(schema?.enum) && !schema.enum.includes(val)) {
    throw new WireError(
      "INVALID_ARGUMENT",
      `Invalid value '${String(val)}' for '${key}' in MCP tool '${toolName}' (allowed: ${schema.enum.join(", ")})`,
    );
  }
}

export function validateMcpToolArguments(
  spec: SelfMcpToolSpec,
  rawArgs: unknown,
): Record<string, unknown> {
  const args = assertMcpObjectArgs(spec.name, rawArgs);
  const props = spec.inputSchema.properties;
  assertKnownAndRequiredArgs(spec.name, args, props, spec.inputSchema.required);

  for (const [key, val] of Object.entries(args)) {
    if (val !== undefined) {
      validateMcpPropertyValue(spec.name, key, val, props[key]);
    }
  }
  return args;
}
