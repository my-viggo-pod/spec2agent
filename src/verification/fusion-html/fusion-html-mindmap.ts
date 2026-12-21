import type { ApiSpecIR } from "../../ir/api-spec-ir.js";
import type { FusionDriftEntry } from "./fusion-html-template.js";

const HTTP_METHODS = [
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
  "trace",
] as const;

export interface NormalizedMindmapNode {
  content: string;
  children?: NormalizedMindmapNode[];
  meta?: {
    operationId?: string;
    method?: string;
    path?: string;
    source?: string;
    driftCount?: number;
    kind?: string;
  };
}

function extractMindmapMeta(rawMeta: unknown, kind?: unknown): NormalizedMindmapNode["meta"] {
  const rec =
    rawMeta && typeof rawMeta === "object" && !Array.isArray(rawMeta)
      ? (rawMeta as Record<string, unknown>)
      : undefined;
  const meta: NonNullable<NormalizedMindmapNode["meta"]> = {};
  if (typeof rec?.operationId === "string") meta.operationId = rec.operationId;
  if (typeof rec?.method === "string") meta.method = rec.method;
  if (typeof rec?.path === "string") meta.path = rec.path;
  if (typeof rec?.source === "string") meta.source = rec.source;
  if (typeof rec?.driftCount === "number") meta.driftCount = rec.driftCount;
  if (typeof kind === "string") meta.kind = kind;
  return Object.keys(meta).length > 0 ? meta : undefined;
}

/**
 * 兼容多种外部 mindmap 输入结构：
 * 1. `buildApiMindmap()` 产物 `{ title, generatedAt, root: { id, label, kind, meta, children } }`
 * 2. Markmap 原生树 `{ content, children, meta }`
 * 3. 通用节点 `{ label|title|name, children, meta }` 或 `{ nodes: [...] }`
 */
export function normalizeExternalMindmap(raw: unknown, fallbackTitle: string): NormalizedMindmapNode {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    // 解包 buildApiMindmap() 的 MindmapArtifact { title, generatedAt, root }
    if (rec.root && typeof rec.root === "object" && !Array.isArray(rec.root)) {
      return normalizeExternalMindmap(
        rec.root,
        typeof rec.title === "string" ? rec.title : fallbackTitle,
      );
    }
    if (typeof rec.content === "string") {
      const rawChildren = Array.isArray(rec.children) ? rec.children : [];
      const meta = extractMindmapMeta(rec.meta, rec.kind);
      return {
        content: rec.content,
        ...(rawChildren.length > 0
          ? { children: rawChildren.map((c) => normalizeExternalMindmap(c, "Node")) }
          : {}),
        ...(meta ? { meta } : {}),
      };
    }
    if (typeof rec.label === "string" || typeof rec.title === "string" || typeof rec.name === "string") {
      const label = String(rec.label ?? rec.title ?? rec.name);
      const rawChildren = Array.isArray(rec.children) ? rec.children : [];
      const meta = extractMindmapMeta(rec.meta, rec.kind);
      return {
        content: label,
        ...(rawChildren.length > 0
          ? { children: rawChildren.map((c) => normalizeExternalMindmap(c, "Node")) }
          : {}),
        ...(meta ? { meta } : {}),
      };
    }
    if (Array.isArray(rec.nodes)) {
      return {
        content: fallbackTitle,
        children: rec.nodes.map((n) => normalizeExternalMindmap(n, "Node")),
      };
    }
  }
  return { content: typeof raw === "string" ? raw : fallbackTitle };
}

export function buildAutoMindmapTree(
  spec: ApiSpecIR,
  entries: readonly FusionDriftEntry[],
): NormalizedMindmapNode {
  const byTag = new Map<string, NormalizedMindmapNode[]>();
  for (const entry of entries) {
    const pathItem = spec.paths[entry.path];
    const op = pathItem?.[entry.method.toLowerCase() as (typeof HTTP_METHODS)[number]];
    const tag = op?.tags?.[0] ?? "default";
    const children: NormalizedMindmapNode[] = [];
    if (entry.sourceRef) {
      children.push({ content: `source: ${entry.sourceRef}`, meta: { kind: "source" } });
    }
    if (entry.callers.length > 0) {
      children.push({
        content: `callers (${entry.callers.length})`,
        meta: { kind: "caller" },
        children: entry.callers.map((c) => ({ content: c, meta: { kind: "caller" } })),
      });
    }
    if (entry.callees.length > 0) {
      children.push({
        content: `callees (${entry.callees.length})`,
        meta: { kind: "callee" },
        children: entry.callees.map((c) => ({ content: c, meta: { kind: "callee" } })),
      });
    }
    if (entry.drifts.length > 0) {
      children.push({
        content: `drift (${entry.drifts.length})`,
        meta: { kind: "drift" },
        children: entry.drifts.map((d) => ({ content: d, meta: { kind: "drift" } })),
      });
    }
    const list = byTag.get(tag) ?? [];
    list.push({
      content: `[${entry.method}] ${entry.path}${entry.source !== "unknown" ? ` (${entry.source})` : ""}`,
      ...(children.length > 0 ? { children } : {}),
      meta: {
        kind: "endpoint",
        operationId: entry.operationId,
        method: entry.method,
        path: entry.path,
        source: entry.source,
        driftCount: entry.drifts.length,
      },
    });
    byTag.set(tag, list);
  }

  return {
    content: `${spec.info.title} v${spec.info.version}`,
    meta: { kind: "root" },
    children: [...byTag.entries()].map(([tag, nodes]) => ({
      content: tag,
      meta: { kind: "tag" },
      children: nodes,
    })),
  };
}
