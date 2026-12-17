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

/**
 * ApiForge 自身 MCP Server 完整 8 工具注册表（严格 1:1 映射 CLI 命令，零占位）
 */
export const SELF_MCP_TOOLS: readonly SelfMcpToolSpec[] = [
  {
    name: "apiforge_parse",
    cliCommand: "parse",
    description: "Parse documents (PDF, Office, Markdown, HTML, XML, ZIP, media, URLs) into DocumentIR/Markdown/OpenAPI",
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
    name: "apiforge_read_code",
    cliCommand: "read-code",
    description: "Extract ApiSpecIR, api.md, CallGraphIR, and mindmap from TS/JS/Python/Go or graph-fallback codebases",
    inputSchema: {
      type: "object",
      required: ["entry"],
      properties: {
        entry: { type: "string", description: "Entry file or directory inside workdir" },
        lang: { type: "string", enum: ["ts", "js", "python", "go", "auto", "other"] },
        emit: { type: "string", enum: ["openapi", "md", "all"] },
        withCallGraph: { type: "boolean" },
        withMindmap: { type: "boolean" },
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
      pushOpt(argv, "--out", a.out);
      pushOpt(argv, "--out-dir", a.outDir);
      return argv;
    },
  },
  {
    name: "apiforge_export_rag",
    cliCommand: "export-rag",
    description: "Chunk and export API/document artifacts into ChromaDB and/or JSONL RAG bundles offline",
    inputSchema: {
      type: "object",
      required: ["input", "output"],
      properties: {
        input: { type: "string" },
        output: { type: "string" },
        emit: { type: "string", enum: ["chroma", "jsonl", "both"] },
        domain: { type: "string", enum: ["api", "design", "intel"] },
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
      pushBool(argv, "--parent-child", a.parentChild);
      pushBool(argv, "--with-retrieval-hints", a.withRetrievalHints);
      return argv;
    },
  },
  {
    name: "apiforge_kb_query",
    cliCommand: "kb query",
    description: "Query a domain-isolated local knowledge base using weighted RRF with offline BM25 fallback",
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
      return argv;
    },
  },
  {
    name: "apiforge_gen_mock",
    cliCommand: "gen-mock",
    description: "Generate deterministic 200/4xx/5xx mock suites per OpenAPI endpoint",
    inputSchema: {
      type: "object",
      required: ["input"],
      properties: {
        input: { type: "string" },
        output: { type: "string" },
        enhance: { type: "boolean" },
      },
    },
    toArgv: (a) => {
      const argv = ["gen-mock"];
      pushOpt(argv, "--input", a.input);
      pushOpt(argv, "--output", a.output);
      pushBool(argv, "--enhance", a.enhance);
      return argv;
    },
  },
  {
    name: "apiforge_gen_eval",
    cliCommand: "gen-eval",
    description: "Generate Python pytest contract suites and optionally execute local smoke verification loop",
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
    name: "apiforge_preview",
    cliCommand: "preview",
    description: "Build a single self-contained offline HTML preview document for an OpenAPI spec",
    inputSchema: {
      type: "object",
      required: ["input"],
      properties: {
        input: { type: "string" },
        output: { type: "string" },
        category: { type: "string" },
        lang: { type: "string", enum: ["zh", "en"] },
      },
    },
    toArgv: (a) => {
      const argv = ["preview"];
      pushOpt(argv, "--input", a.input);
      pushOpt(argv, "--output", a.output);
      pushOpt(argv, "--category", a.category);
      pushOpt(argv, "--lang", a.lang);
      return argv;
    },
  },
  {
    name: "apiforge_package",
    cliCommand: "package",
    description: "Package target OpenAPI 3.0.3 into SKILL.md, mcp-server.json, and skills-batch.json offline",
    inputSchema: {
      type: "object",
      required: ["input", "output"],
      properties: {
        input: { type: "string" },
        output: { type: "string" },
        name: { type: "string" },
        baseUrl: { type: "string" },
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
      pushBool(argv, "--skill", a.skill);
      pushBool(argv, "--mcp", a.mcp);
      return argv;
    },
  },
];

export const SELF_MCP_TOOL_BY_NAME: ReadonlyMap<string, SelfMcpToolSpec> = new Map(
  SELF_MCP_TOOLS.map((t) => [t.name, t]),
);
