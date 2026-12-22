import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import { validateCallGraphIR, type CallGraphEdge, type CallGraphNode } from "../../ir/call-graph-ir.js";
import { computeContentHash } from "../../ir/hash.js";
import { resolveExecutableName, resolveToolBinary } from "../../runtime/platform.js";
import { buildSanitizedEnv } from "../../runtime/subprocess-runner.js";
import type { AstSymbol, GraphEnrichmentResult, GraphRouteBinding } from "./types.js";

function resolveDefaultCbmBin(): string {
  const localDir = path.join(os.homedir(), ".local", "bin");
  const found = resolveToolBinary(["codebase-memory-mcp"], { extraDirs: [localDir] });
  if (found) return found;
  return path.join(localDir, resolveExecutableName("codebase-memory-mcp"));
}

function parsePositiveLine(raw: string | undefined, fallback = 1): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}

function extractToolText(result: unknown): string {
  const res = result as { content?: Array<{ type?: string; text?: string }> };
  if (!Array.isArray(res?.content)) return "";
  return res.content
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text!)
    .join("\n");
}

/**
 * 解析 codebase-memory-mcp v0.12 列式文本或 JSON 结果为统一行数组
 */
export function parseCbmRows(text: string): Array<Record<string, string>> {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed as Array<Record<string, string>>;
      }
      if (typeof parsed === "object" && parsed !== null) {
        const rec = parsed as { rows?: unknown; projects?: unknown; results?: unknown };
        if (Array.isArray(rec.rows)) return rec.rows as Array<Record<string, string>>;
        if (Array.isArray(rec.projects)) return rec.projects as Array<Record<string, string>>;
        if (Array.isArray(rec.results)) return rec.results as Array<Record<string, string>>;
      }
    } catch {
      // 回退到文本解析
    }
  }

  const lines = trimmed.split(/\r?\n/);
  const rows: Array<Record<string, string>> = [];
  let cols: string[] | undefined;

  for (const line of lines) {
    const colMatch = /\(cols:\s*([^)]+)\)/.exec(line);
    if (colMatch) {
      cols = colMatch[1]!.trim().split(/\s+/);
      continue;
    }
    if (cols && line.startsWith("  ")) {
      const parts = line
        .trim()
        .split(/\s+/)
        .map((p) => p.replace(/^"|"$/g, ""));
      if (parts.length >= 1 && parts[0] !== "") {
        const row: Record<string, string> = {};
        for (let i = 0; i < cols.length; i += 1) {
          row[cols[i]!] = parts[i] ?? "";
        }
        rows.push(row);
      }
    } else if (cols && !line.startsWith("  ")) {
      cols = undefined;
    }
  }
  return rows;
}

/**
 * 解析 trace_path 文本或 JSON 输出中的 callers 与 callees 列表
 */
export function parseTracePathOutput(text: string): {
  callers: string[];
  callees: string[];
} {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        callers?: Array<{ qn?: string; qualifiedName?: string; name?: string } | string>;
        callees?: Array<{ qn?: string; qualifiedName?: string; name?: string } | string>;
      };
      const normalizeList = (
        arr: Array<{ qn?: string; qualifiedName?: string; name?: string } | string> | undefined,
      ) =>
        (arr ?? [])
          .map((item) =>
            typeof item === "string"
              ? item
              : item.qualifiedName ?? item.qn ?? item.name ?? "",
          )
          .filter((s) => s.length > 0);
      return {
        callers: normalizeList(parsed.callers),
        callees: normalizeList(parsed.callees),
      };
    } catch {
      // 回退到文本解析
    }
  }

  const callers: string[] = [];
  const callees: string[] = [];
  let section: "callers" | "callees" | undefined;

  for (const line of trimmed.split(/\r?\n/)) {
    if (/^callees:\s*\d+/i.test(line)) {
      section = "callees";
      continue;
    }
    if (/^callers:\s*\d+/i.test(line)) {
      section = "callers";
      continue;
    }
    if (section && line.startsWith("  ")) {
      const token = line.trim().split(/\s+/)[0];
      if (token) {
        if (section === "callees") callees.push(token);
        else callers.push(token);
      }
    } else if (!line.startsWith("  ") && !/^\s*$/.test(line)) {
      section = undefined;
    }
  }

  return { callers, callees };
}

function normalizeHttpMethod(
  raw: string | undefined,
): GraphRouteBinding["method"] {
  const upper = (raw ?? "GET").toUpperCase();
  if (
    upper === "GET" ||
    upper === "POST" ||
    upper === "PUT" ||
    upper === "PATCH" ||
    upper === "DELETE" ||
    upper === "HEAD" ||
    upper === "OPTIONS" ||
    upper === "TRACE"
  ) {
    return upper;
  }
  return "GET";
}

export interface CbmQueryOptions {
  readonly rootDir: string;
  readonly workdir: string;
  readonly symbols: readonly AstSymbol[];
  readonly cbmCommand?: string;
  readonly cbmArgs?: readonly string[];
  readonly timeoutMs?: number;
}

/**
 * 第二层只读 codebase-memory-mcp 客户端：
 * - 仅当目标项目尚未建索引时调用一次 index_repository
 * - 查询 HANDLES / HTTP_CALLS / IMPLEMENTS 与 trace_path(direction="both", depth=3)
 * - MCP 二进制不可达或故障时降级为 degraded: "no_call_graph"，绝不阻断 AST 产出
 */
type TimeoutRunner = <T>(promise: Promise<T>, label: string) => Promise<T>;

interface CbmGraphBuilder {
  readonly nodeMap: Map<string, CallGraphNode>;
  readonly edges: CallGraphEdge[];
  ensureNode(
    id: string,
    qualifiedName: string,
    kind?: string,
    file?: string,
    line?: number,
    signature?: string,
  ): void;
}

function createTimeoutRunner(callTimeoutMs: number): TimeoutRunner {
  return async <T>(promise: Promise<T>, label: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`${label} timed out after ${callTimeoutMs}ms`)),
            callTimeoutMs,
          );
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}

function createGraphBuilder(symbols: readonly AstSymbol[]): CbmGraphBuilder {
  const nodeMap = new Map<string, CallGraphNode>();
  const edges: CallGraphEdge[] = [];
  const ensureNode: CbmGraphBuilder["ensureNode"] = (
    id,
    qualifiedName,
    kind = "function",
    file = "unknown",
    line = 1,
    signature = qualifiedName,
  ) => {
    if (!nodeMap.has(id)) {
      nodeMap.set(id, {
        id,
        qualifiedName,
        kind,
        file,
        line: Math.max(1, line),
        signature,
      });
    }
  };
  for (const sym of symbols) {
    ensureNode(sym.qualifiedName, sym.qualifiedName, sym.kind, sym.relativeFile, sym.line, sym.signature);
  }
  return { nodeMap, edges, ensureNode };
}

async function resolveOrIndexCbmProject(
  client: Client,
  withTimeout: TimeoutRunner,
  safeRoot: string,
): Promise<string> {
  const projectsRes = await withTimeout(
    client.callTool({ name: "list_projects", arguments: {} }),
    "list_projects",
  );
  const projectRows = parseCbmRows(extractToolText(projectsRes));
  const resolvedRoot = fs.realpathSync(safeRoot);
  const existing = projectRows.find((r) => {
    const rp = r.root_path || r.rootPath || "";
    try {
      return fs.realpathSync(rp) === resolvedRoot;
    } catch {
      return rp === safeRoot || rp === resolvedRoot;
    }
  })?.name;
  if (existing) return existing;

  // 唯一写入例外：未建索引时调用一次 index_repository
  await withTimeout(
    client.callTool({ name: "index_repository", arguments: { repo_path: resolvedRoot } }),
    "index_repository",
  );
  const afterProjects = await withTimeout(
    client.callTool({ name: "list_projects", arguments: {} }),
    "list_projects",
  );
  const afterRows = parseCbmRows(extractToolText(afterProjects));
  return (
    afterRows.find((r) => (r.root_path || r.rootPath) === resolvedRoot)?.name ??
    resolvedRoot.replace(/^\//, "").replace(/[^a-zA-Z0-9]+/g, "-")
  );
}

async function collectHandlesBindings(
  client: Client,
  withTimeout: TimeoutRunner,
  projectName: string,
  graph: CbmGraphBuilder,
): Promise<GraphRouteBinding[]> {
  const routeBindings: GraphRouteBinding[] = [];
  const handlesRes = await withTimeout(
    client.callTool({
      name: "query_graph",
      arguments: {
        project: projectName,
        query:
          "MATCH (r)-[e:HANDLES]->(h) RETURN r.name, r.method, r.path, h.name, h.qualified_name, h.file_path, h.start_line LIMIT 200",
      },
    }),
    "query_graph(HANDLES)",
  );
  for (const row of parseCbmRows(extractToolText(handlesRes))) {
    const urlPath = row["r.path"] || row.path || row["r.name"] || "/";
    const handlerName = row["h.name"] || row.handlerName || "";
    const handlerQn = row["h.qualified_name"] || row.handlerQualifiedName || handlerName;
    const routeId = `route:${urlPath}`;
    if (handlerQn) {
      const startLine = parsePositiveLine(row["h.start_line"], 1);
      graph.ensureNode(routeId, urlPath, "route", row["h.file_path"] || "routes", startLine, urlPath);
      graph.ensureNode(handlerQn, handlerQn, "function", row["h.file_path"] || "unknown", startLine, handlerName || handlerQn);
      graph.edges.push({ from: routeId, to: handlerQn, type: "HANDLES" });
    }
    routeBindings.push({
      method: normalizeHttpMethod(row["r.method"] || row.method),
      path: urlPath.startsWith("/") ? urlPath : `/${urlPath}`,
      ...(handlerName ? { handlerName } : {}),
      ...(handlerQn ? { handlerQualifiedName: handlerQn } : {}),
      ...(row["h.file_path"] ? { filePath: row["h.file_path"] } : {}),
      ...(row["h.start_line"] ? { line: parsePositiveLine(row["h.start_line"], 1) } : {}),
    });
  }
  return routeBindings;
}

async function collectHttpCallsEdges(
  client: Client,
  withTimeout: TimeoutRunner,
  projectName: string,
  graph: CbmGraphBuilder,
): Promise<void> {
  const httpCallsRes = await withTimeout(
    client.callTool({
      name: "query_graph",
      arguments: {
        project: projectName,
        query:
          "MATCH (a)-[e:HTTP_CALLS]->(b) RETURN a.qualified_name, a.name, b.qualified_name, b.name, e.method, e.url LIMIT 200",
      },
    }),
    "query_graph(HTTP_CALLS)",
  );
  for (const row of parseCbmRows(extractToolText(httpCallsRes))) {
    const fromQn = row["a.qualified_name"] || row["a.name"] || "";
    const toQn = row["b.qualified_name"] || row["b.name"] || row["e.url"] || "";
    if (fromQn && toQn) {
      graph.ensureNode(fromQn, fromQn);
      graph.ensureNode(toQn, toQn, "endpoint");
      graph.edges.push({ from: fromQn, to: toQn, type: "HTTP_CALLS" });
    }
  }
}

async function collectImplementsRelations(
  client: Client,
  withTimeout: TimeoutRunner,
  projectName: string,
  graph: CbmGraphBuilder,
): Promise<Array<{ interfaceName: string; implementationName: string }>> {
  const implementsRelations: Array<{ interfaceName: string; implementationName: string }> = [];
  const implRes = await withTimeout(
    client.callTool({
      name: "query_graph",
      arguments: {
        project: projectName,
        query:
          "MATCH (c)-[:IMPLEMENTS]->(i) RETURN c.qualified_name, c.name, i.qualified_name, i.name LIMIT 200",
      },
    }),
    "query_graph(IMPLEMENTS)",
  );
  for (const row of parseCbmRows(extractToolText(implRes))) {
    const implQn = row["c.qualified_name"] || row["c.name"] || "";
    const ifaceQn = row["i.qualified_name"] || row["i.name"] || "";
    if (implQn && ifaceQn) {
      graph.ensureNode(implQn, implQn, "class");
      graph.ensureNode(ifaceQn, ifaceQn, "interface");
      graph.edges.push({ from: implQn, to: ifaceQn, type: "IMPLEMENTS" });
      implementsRelations.push({ interfaceName: ifaceQn, implementationName: implQn });
    }
  }
  return implementsRelations;
}

async function traceSymbolCallPaths(
  client: Client,
  withTimeout: TimeoutRunner,
  projectName: string,
  symbols: readonly AstSymbol[],
  routeBindings: readonly GraphRouteBinding[],
  graph: CbmGraphBuilder,
): Promise<{
  callersByTarget: Map<string, string[]>;
  calleesByTarget: Map<string, string[]>;
}> {
  const targetNames = new Set<string>();
  for (const rb of routeBindings) {
    if (rb.handlerName) targetNames.add(rb.handlerName);
  }
  for (const sym of symbols.slice(0, 12)) {
    if (sym.kind === "function" || sym.kind === "method") {
      targetNames.add(sym.name);
    }
  }

  const callersByTarget = new Map<string, string[]>();
  const calleesByTarget = new Map<string, string[]>();
  for (const fnName of [...targetNames].slice(0, 15)) {
    const traceRes = await withTimeout(
      client.callTool({
        name: "trace_path",
        arguments: {
          project: projectName,
          function_name: fnName,
          direction: "both",
          depth: 3,
        },
      }),
      `trace_path(${fnName})`,
    );
    const { callers, callees } = parseTracePathOutput(extractToolText(traceRes));
    callersByTarget.set(fnName, callers);
    calleesByTarget.set(fnName, callees);

    graph.ensureNode(fnName, fnName);
    for (const caller of callers) {
      graph.ensureNode(caller, caller);
      graph.edges.push({ from: caller, to: fnName, type: "CALLS" });
    }
    for (const callee of callees) {
      graph.ensureNode(callee, callee);
      graph.edges.push({ from: fnName, to: callee, type: "CALLS" });
    }
  }
  return { callersByTarget, calleesByTarget };
}

function enrichRouteBindings(
  routeBindings: readonly GraphRouteBinding[],
  callersByTarget: ReadonlyMap<string, string[]>,
  calleesByTarget: ReadonlyMap<string, string[]>,
): GraphRouteBinding[] {
  return routeBindings.map((rb) => {
    const key = rb.handlerName ?? rb.handlerQualifiedName ?? "";
    const callers = key ? callersByTarget.get(key) : undefined;
    const callees = key ? calleesByTarget.get(key) : undefined;
    return {
      ...rb,
      ...(callers && callers.length > 0 ? { callers } : {}),
      ...(callees && callees.length > 0 ? { callees } : {}),
    };
  });
}

function buildCallGraphIr(safeRoot: string, projectName: string, graph: CbmGraphBuilder) {
  const nodes = [...graph.nodeMap.values()];
  const contentHash = computeContentHash({ nodes, edges: graph.edges });
  return validateCallGraphIR({
    nodes,
    edges: graph.edges,
    provenance: {
      artifactId: `cg-${contentHash.slice("sha256:".length, "sha256:".length + 12)}`,
      sourcePath: safeRoot,
      contentHash,
      producer: "spec2agent/cbm-graph-client",
      producedAt: new Date().toISOString(),
      pageOrLineRef: `project:${projectName}`,
    },
  });
}

export async function queryCbmGraphEnrichment(
  opts: CbmQueryOptions,
): Promise<GraphEnrichmentResult> {
  const command =
    opts.cbmCommand ??
    process.env.SPEC2AGENT_CBM_BIN?.trim() ??
    resolveDefaultCbmBin();
  const safeRoot = assertWithinWorkdir(opts.workdir, opts.rootDir);

  if (command.includes("\0") || !path.isAbsolute(command) || !fs.existsSync(command)) {
    return {
      routeBindings: [],
      implementsRelations: [],
      degraded: "no_call_graph",
      degradedReason: `codebase-memory-mcp binary not found at '${command}'`,
    };
  }

  const transport = new StdioClientTransport({
    command,
    args: opts.cbmArgs ? [...opts.cbmArgs] : [],
    cwd: safeRoot,
    env: buildSanitizedEnv(["PATH", "LANG", "LC_ALL", "HOME"]),
    stderr: "pipe",
  });
  const client = new Client(
    { name: "spec2agent-code-intel", version: "0.1.0" },
    { capabilities: {} },
  );
  const withTimeout = createTimeoutRunner(opts.timeoutMs ?? 15_000);

  try {
    await withTimeout(client.connect(transport), "MCP connect");
    const projectName = await resolveOrIndexCbmProject(client, withTimeout, safeRoot);
    const graph = createGraphBuilder(opts.symbols);
    const routeBindings = await collectHandlesBindings(client, withTimeout, projectName, graph);
    await collectHttpCallsEdges(client, withTimeout, projectName, graph);
    const implementsRelations = await collectImplementsRelations(client, withTimeout, projectName, graph);
    const { callersByTarget, calleesByTarget } = await traceSymbolCallPaths(
      client,
      withTimeout,
      projectName,
      opts.symbols,
      routeBindings,
      graph,
    );

    return {
      callGraph: buildCallGraphIr(safeRoot, projectName, graph),
      routeBindings: enrichRouteBindings(routeBindings, callersByTarget, calleesByTarget),
      implementsRelations,
      degraded: null,
    };
  } catch (err) {
    return {
      routeBindings: [],
      implementsRelations: [],
      degraded: "no_call_graph",
      degradedReason: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await transport.close().catch(() => {});
  }
}
