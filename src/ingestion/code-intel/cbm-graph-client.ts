import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import { validateCallGraphIR, type CallGraphEdge, type CallGraphNode } from "../../ir/call-graph-ir.js";
import { computeContentHash } from "../../ir/hash.js";
import { buildSanitizedEnv } from "../../runtime/subprocess-runner.js";
import type { AstSymbol, GraphEnrichmentResult, GraphRouteBinding } from "./types.js";

function resolveDefaultCbmBin(): string {
  const fromHome = path.join(os.homedir(), ".local/bin/codebase-memory-mcp");
  if (fs.existsSync(fromHome)) return fromHome;
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, "codebase-memory-mcp");
    if (fs.existsSync(candidate)) return candidate;
  }
  return fromHome;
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
export async function queryCbmGraphEnrichment(
  opts: CbmQueryOptions,
): Promise<GraphEnrichmentResult> {
  const command =
    opts.cbmCommand ??
    process.env.APIFORGE_CBM_BIN?.trim() ??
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
    { name: "api-forge-code-intel", version: "0.1.0" },
    { capabilities: {} },
  );

  const callTimeoutMs = opts.timeoutMs ?? 15_000;
  const withTimeout = async <T>(promise: Promise<T>, label: string): Promise<T> => {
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

  try {
    await withTimeout(client.connect(transport), "MCP connect");

    // 1. 只读检查是否已有索引
    const projectsRes = await withTimeout(
      client.callTool({ name: "list_projects", arguments: {} }),
      "list_projects",
    );
    const projectRows = parseCbmRows(extractToolText(projectsRes));
    const resolvedRoot = fs.realpathSync(safeRoot);
    let projectName = projectRows.find((r) => {
      const rp = r.root_path || r.rootPath || "";
      try {
        return fs.realpathSync(rp) === resolvedRoot;
      } catch {
        return rp === safeRoot || rp === resolvedRoot;
      }
    })?.name;

    if (!projectName) {
      // 唯一写入例外：未建索引时调用一次 index_repository
      const idxRes = await withTimeout(
        client.callTool({
          name: "index_repository",
          arguments: { repo_path: resolvedRoot },
        }),
        "index_repository",
      );
      const afterProjects = await withTimeout(
        client.callTool({ name: "list_projects", arguments: {} }),
        "list_projects",
      );
      const afterRows = parseCbmRows(extractToolText(afterProjects));
      projectName =
        afterRows.find((r) => (r.root_path || r.rootPath) === resolvedRoot)?.name ??
        resolvedRoot
          .replace(/^\//, "")
          .replace(/[^a-zA-Z0-9]+/g, "-");
      void idxRes;
    }

    const nodeMap = new Map<string, CallGraphNode>();
    const edges: CallGraphEdge[] = [];

    const ensureNode = (
      id: string,
      qualifiedName: string,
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

    for (const sym of opts.symbols) {
      ensureNode(
        sym.qualifiedName,
        sym.qualifiedName,
        sym.kind,
        sym.relativeFile,
        sym.line,
        sym.signature,
      );
    }

    // 2. 查询 HANDLES 边（Route -> Handler）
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
        ensureNode(
          routeId,
          urlPath,
          "route",
          row["h.file_path"] || "routes",
          startLine,
          urlPath,
        );
        ensureNode(
          handlerQn,
          handlerQn,
          "function",
          row["h.file_path"] || "unknown",
          startLine,
          handlerName || handlerQn,
        );
        edges.push({ from: routeId, to: handlerQn, type: "HANDLES" });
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

    // 3. 查询 HTTP_CALLS 边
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
        ensureNode(fromQn, fromQn);
        ensureNode(toQn, toQn, "endpoint");
        edges.push({ from: fromQn, to: toQn, type: "HTTP_CALLS" });
      }
    }

    // 4. 查询 IMPLEMENTS 边
    const implementsRelations: Array<{
      interfaceName: string;
      implementationName: string;
    }> = [];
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
        ensureNode(implQn, implQn, "class");
        ensureNode(ifaceQn, ifaceQn, "interface");
        edges.push({ from: implQn, to: ifaceQn, type: "IMPLEMENTS" });
        implementsRelations.push({
          interfaceName: ifaceQn,
          implementationName: implQn,
        });
      }
    }

    // 5. 按 graph.trace_depth = 3 (direction=both) 为关键符号补齐 callers / callees
    const targetNames = new Set<string>();
    for (const rb of routeBindings) {
      if (rb.handlerName) targetNames.add(rb.handlerName);
    }
    for (const sym of opts.symbols.slice(0, 12)) {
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

      ensureNode(fnName, fnName);
      for (const caller of callers) {
        ensureNode(caller, caller);
        edges.push({ from: caller, to: fnName, type: "CALLS" });
      }
      for (const callee of callees) {
        ensureNode(callee, callee);
        edges.push({ from: fnName, to: callee, type: "CALLS" });
      }
    }

    const enrichedBindings = routeBindings.map((rb) => {
      const key = rb.handlerName ?? rb.handlerQualifiedName ?? "";
      return {
        ...rb,
        ...(key && callersByTarget.get(key)?.length
          ? { callers: callersByTarget.get(key) }
          : {}),
        ...(key && calleesByTarget.get(key)?.length
          ? { callees: calleesByTarget.get(key) }
          : {}),
      };
    });

    const contentHash = computeContentHash({
      nodes: [...nodeMap.values()],
      edges,
    });
    const callGraph = validateCallGraphIR({
      nodes: [...nodeMap.values()],
      edges,
      provenance: {
        artifactId: `cg-${contentHash.slice("sha256:".length, "sha256:".length + 12)}`,
        sourcePath: safeRoot,
        contentHash,
        producer: "api-forge/cbm-graph-client",
        producedAt: new Date().toISOString(),
        pageOrLineRef: `project:${projectName}`,
      },
    });

    return {
      callGraph,
      routeBindings: enrichedBindings,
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
