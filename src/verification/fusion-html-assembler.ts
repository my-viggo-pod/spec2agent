import fsSync from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ApiSpecDriftItem,
  ApiSpecIR,
  ApiSpecOperation,
  ApiSpecSourceKind,
} from "../ir/api-spec-ir.js";
import { computeContentHash } from "../ir/hash.js";
import { resolveGroupForEndpoint } from "./endpoint-group.js";
import { buildOfflinePreviewHtml, resolveLocalizedText } from "./preview-builder.js";
import {
  DEFAULT_PREVIEW_BASE_URL,
  type MockBundle,
  type PreviewBuildResult,
  type PreviewCategoryMap,
} from "./types.js";

const require = createRequire(import.meta.url);

export type PreviewRenderer = "scalar" | "basic";

export interface FusionDriftEntry {
  readonly method: string;
  readonly path: string;
  readonly operationId: string;
  readonly summary: string;
  readonly source: ApiSpecSourceKind | "unknown";
  readonly drifts: readonly string[];
  readonly driftItems: readonly ApiSpecDriftItem[];
  readonly sourceRef?: string;
  readonly callers: readonly string[];
  readonly callees: readonly string[];
}

export interface FusionDriftSummary {
  readonly total: number;
  readonly docOnly: number;
  readonly codeOnly: number;
  readonly fused: number;
  readonly unknown: number;
  readonly withDrift: number;
}

export interface FusionHtmlAssets {
  readonly scalarJs?: string;
  readonly scalarCss?: string;
  readonly markmapJs?: string;
  readonly d3Js?: string;
}

export interface FusionHtmlOptions {
  readonly lang?: "zh" | "en";
  readonly category?: PreviewCategoryMap;
  readonly defaultBaseUrl?: string;
  readonly renderer?: PreviewRenderer;
  readonly mindmap?: unknown;
  readonly evalSummary?: unknown;
  /** 仅用于测试或自定义资产路径覆盖；传 null 强制触发 basic 确定性降级 */
  readonly assetsOverride?: FusionHtmlAssets | null;
}

export interface FusionPreviewBuildResult extends PreviewBuildResult {
  readonly renderer: PreviewRenderer;
  readonly degraded?: "basic-html";
  readonly driftSummary: FusionDriftSummary;
  readonly hasMindmap: boolean;
}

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

let cachedAssets: FusionHtmlAssets | null | undefined;

function resolvePackageDir(pkgName: string): string | undefined {
  try {
    return path.dirname(require.resolve(`${pkgName}/package.json`));
  } catch {
    // Fallback when package.json is not listed in package exports
  }
  try {
    let dir = path.dirname(require.resolve(pkgName));
    for (let i = 0; i < 6; i += 1) {
      const candidate = path.join(dir, "package.json");
      if (fsSync.existsSync(candidate)) {
        try {
          const parsed = JSON.parse(fsSync.readFileSync(candidate, "utf8")) as { name?: string };
          if (parsed.name === pkgName) return dir;
        } catch {
          // ignore malformed package.json
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // Fallback to walking node_modules upward from current module and cwd
  }
  const startDirs = [path.dirname(fileURLToPath(import.meta.url)), process.cwd()];
  for (const start of startDirs) {
    let dir = start;
    for (let i = 0; i < 8; i += 1) {
      const candidate = path.join(dir, "node_modules", pkgName);
      if (fsSync.existsSync(path.join(candidate, "package.json"))) {
        return candidate;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return undefined;
}

function readPackageFile(pkgName: string, relPaths: readonly string[]): string | undefined {
  const pkgDir = resolvePackageDir(pkgName);
  if (!pkgDir) return undefined;
  for (const rel of relPaths) {
    const full = path.join(pkgDir, rel);
    if (fsSync.existsSync(full)) {
      return fsSync.readFileSync(full, "utf8");
    }
  }
  return undefined;
}

/**
 * 从本地 node_modules 读取 Scalar 预构建浏览器资产（零网络、零 CDN）。
 * 优先加载完整的 `dist/style.css`（避免误用 221B `dist/styles/standalone.css` stub）。
 */
export function loadLocalFusionAssets(): FusionHtmlAssets | null {
  if (cachedAssets !== undefined) return cachedAssets;
  const scalarJs = readPackageFile("@scalar/api-reference", [
    "dist/browser/standalone.js",
    "dist/browser/standalone.esm.js",
  ]);
  if (!scalarJs) {
    cachedAssets = null;
    return null;
  }
  const scalarCss = readPackageFile("@scalar/api-reference", [
    "dist/style.css",
    "dist/styles/standalone.css",
  ]);
  cachedAssets = {
    scalarJs,
    ...(scalarCss ? { scalarCss } : {}),
  };
  return cachedAssets;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 严格转义嵌入 <script> 的 JSON 载荷，防止 `</script>`、`<!--` 与 U+2028/U+2029 注入
 */
export function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * 防止内联第三方 JS 源码中的字面量 `</script` 提前闭合外层 <script> 标签
 */
function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, "<\\/script");
}

function extractDriftEntries(
  spec: ApiSpecIR,
  lang: "zh" | "en",
): { entries: FusionDriftEntry[]; summary: FusionDriftSummary } {
  const entries: FusionDriftEntry[] = [];
  let docOnly = 0;
  let codeOnly = 0;
  let fused = 0;
  let unknown = 0;
  let withDrift = 0;

  for (const [urlPath, item] of Object.entries(spec.paths)) {
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!op) continue;
      const source: ApiSpecSourceKind | "unknown" = op["x-apiforge-source"] ?? "unknown";
      if (source === "doc-only") docOnly += 1;
      else if (source === "code-only") codeOnly += 1;
      else if (source === "fused") fused += 1;
      else unknown += 1;

      const drifts = op["x-apiforge-drift"] ?? [];
      const driftItems = op["x-apiforge-drift-items"] ?? [];
      if (drifts.length > 0 || driftItems.length > 0) withDrift += 1;

      const operationId =
        op.operationId ?? `${method}_${urlPath.replace(/[^a-zA-Z0-9]+/g, "_")}`;
      entries.push({
        method: method.toUpperCase(),
        path: urlPath,
        operationId,
        summary: resolveLocalizedText(op.summary, lang),
        source,
        drifts,
        driftItems,
        ...(op["x-source-ref"] ? { sourceRef: op["x-source-ref"] } : {}),
        callers: op["x-callers"] ?? [],
        callees: op["x-callees"] ?? [],
      });
    }
  }

  return {
    entries,
    summary: {
      total: entries.length,
      docOnly,
      codeOnly,
      fused,
      unknown,
      withDrift,
    },
  };
}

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

function buildAutoMindmapTree(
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

function buildLocalizedSpecForScalar(
  spec: ApiSpecIR,
  bundle: MockBundle,
  lang: "zh" | "en",
  category: PreviewCategoryMap | undefined,
  defaultBaseUrl: string,
): Record<string, unknown> {
  const opGroupTitle = new Map<string, string>();
  for (const ep of bundle.endpoints) {
    const g = resolveGroupForEndpoint(ep, category);
    opGroupTitle.set(`${ep.method.toUpperCase()} ${ep.path}`, g.title);
  }

  const localizedPaths: Record<string, Record<string, unknown>> = {};
  for (const [urlPath, pathItem] of Object.entries(spec.paths)) {
    const nextItem: Record<string, unknown> = { ...pathItem };
    for (const method of HTTP_METHODS) {
      const op = pathItem[method] as ApiSpecOperation | undefined;
      if (!op) continue;
      const groupTitle = opGroupTitle.get(`${method.toUpperCase()} ${urlPath}`);
      nextItem[method] = {
        ...op,
        ...(op.summary !== undefined ? { summary: resolveLocalizedText(op.summary, lang) } : {}),
        ...(op.description !== undefined
          ? { description: resolveLocalizedText(op.description, lang) }
          : {}),
        ...(groupTitle ? { tags: [groupTitle] } : {}),
      };
    }
    localizedPaths[urlPath] = nextItem;
  }

  return {
    ...spec,
    servers: spec.servers && spec.servers.length > 0 ? spec.servers : [{ url: defaultBaseUrl }],
    paths: localizedPaths,
  };
}

function renderEvalSummaryBanner(evalSummary: unknown): string {
  if (!evalSummary || typeof evalSummary !== "object") return "";
  const rec = evalSummary as Record<string, unknown>;
  const entries = Object.entries(rec)
    .filter(([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")
    .slice(0, 8);
  if (entries.length === 0) return "";
  const chips = entries
    .map(
      ([k, v]) =>
        `<span class="eval-chip"><strong>${escapeHtml(k)}:</strong> ${escapeHtml(String(v))}</span>`,
    )
    .join("");
  return `<div class="eval-banner" id="eval-summary-banner"><span class="eval-title">Eval Summary</span>${chips}</div>`;
}

/**
 * 构建三视图零 CDN 单文件离线融合 preview.html（Scalar API Reference + 零依赖交互式 SVG CallGraph 思维导图 + Doc-vs-Code 漂移矩阵）。
 * 当指定 renderer="basic" 或本地缺少 Scalar 预构建资产时，确定性降级至 basic 渲染器。
 */
export function buildFusionPreviewHtml(
  spec: ApiSpecIR,
  bundle: MockBundle,
  options: FusionHtmlOptions = {},
): FusionPreviewBuildResult {
  const lang = options.lang ?? "zh";
  const baseUrl = options.defaultBaseUrl ?? DEFAULT_PREVIEW_BASE_URL;
  const requestedRenderer: PreviewRenderer = options.renderer ?? "scalar";
  const { entries: driftEntries, summary: driftSummary } = extractDriftEntries(spec, lang);
  const hasMindmap =
    options.mindmap !== undefined ||
    driftEntries.some((e) => e.callers.length > 0 || e.callees.length > 0);

  if (requestedRenderer === "basic") {
    const basic = buildOfflinePreviewHtml(bundle, {
      lang,
      ...(options.category ? { category: options.category } : {}),
      defaultBaseUrl: baseUrl,
    });
    return {
      ...basic,
      renderer: "basic",
      driftSummary,
      hasMindmap,
    };
  }

  const assets =
    options.assetsOverride !== undefined ? options.assetsOverride : loadLocalFusionAssets();
  if (!assets?.scalarJs) {
    const basic = buildOfflinePreviewHtml(bundle, {
      lang,
      ...(options.category ? { category: options.category } : {}),
      defaultBaseUrl: baseUrl,
    });
    return {
      ...basic,
      renderer: "basic",
      degraded: "basic-html",
      driftSummary,
      hasMindmap,
    };
  }

  const groupMap = new Map<string, { slug: string; title: string; count: number }>();
  for (const ep of bundle.endpoints) {
    const g = resolveGroupForEndpoint(ep, options.category);
    const existing = groupMap.get(g.slug);
    if (existing) existing.count += 1;
    else groupMap.set(g.slug, { slug: g.slug, title: g.title, count: 1 });
  }
  const groups = [...groupMap.values()];

  const localizedSpec = buildLocalizedSpecForScalar(
    spec,
    bundle,
    lang,
    options.category,
    baseUrl,
  );
  const mindmapTree =
    options.mindmap !== undefined
      ? normalizeExternalMindmap(options.mindmap, spec.info.title)
      : buildAutoMindmapTree(spec, driftEntries);

  const driftRowsHtml = driftEntries
    .map((entry) => {
      const badgeClass = `src-${entry.source}`;
      const driftText =
        entry.driftItems.length > 0
          ? `<ul class="drift-list">${entry.driftItems
              .map(
                (item) =>
                  `<li><span class="sev-badge sev-${escapeHtml(item.severity)}">${escapeHtml(item.severity)}</span> ${escapeHtml(item.message)}</li>`,
              )
              .join("")}</ul>`
          : entry.drifts.length > 0
            ? `<ul class="drift-list">${entry.drifts.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>`
            : `<span class="ok-pill">No drift</span>`;
      const graphMeta = [
        entry.sourceRef ? `<div><code>${escapeHtml(entry.sourceRef)}</code></div>` : "",
        entry.callers.length > 0 ? `<div>Callers: ${escapeHtml(entry.callers.join(", "))}</div>` : "",
        entry.callees.length > 0 ? `<div>Callees: ${escapeHtml(entry.callees.join(", "))}</div>` : "",
      ]
        .filter(Boolean)
        .join("");
      return (
        `<tr data-source="${escapeHtml(entry.source)}" data-operation-id="${escapeHtml(entry.operationId)}">` +
        `<td><span class="m m-${escapeHtml(entry.method.toLowerCase())}">${escapeHtml(entry.method)}</span> <code>${escapeHtml(entry.path)}</code></td>` +
        `<td>${escapeHtml(entry.summary || entry.operationId)}</td>` +
        `<td><span class="src-badge ${escapeHtml(badgeClass)}">${escapeHtml(entry.source)}</span></td>` +
        `<td>${graphMeta || "-"}</td>` +
        `<td>${driftText}</td>` +
        `</tr>`
      );
    })
    .join("\n");

  const localizedOverviewHtml = groups
    .map(
      (g) =>
        `<span class="group-chip" data-group="${escapeHtml(g.slug)}">${escapeHtml(g.title)} (${g.count})</span>`,
    )
    .join("");
  const evalBannerHtml = renderEvalSummaryBanner(options.evalSummary);

  const html = `<!doctype html>
<html lang="${lang}" data-theme="light">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src http: https:;" />
<title>${escapeHtml(bundle.apiTitle)} - ApiForge Fusion Preview</title>
${assets.scalarCss ? `<style id="scalar-inline-css">${assets.scalarCss.replace(/<\/style/gi, "<\\/style")}</style>` : ""}
<style>
:root{--bg:#ffffff;--fg:#111827;--muted:#6b7280;--border:#e5e7eb;--card:#f9fafb;--accent:#2563eb;}
[data-theme="dark"]{--bg:#0f172a;--fg:#f1f5f9;--muted:#94a3b8;--border:#334155;--card:#1e293b;--accent:#60a5fa;}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg);}
.af-header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:10px 18px;border-bottom:1px solid var(--border);background:var(--card);position:sticky;top:0;z-index:50;}
.af-brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:15px;}
.af-tabs{display:flex;gap:6px;flex-wrap:wrap;}
.af-tab{padding:6px 12px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--fg);cursor:pointer;font-size:13px;font-weight:500;}
.af-tab.active{background:var(--accent);color:#fff;border-color:var(--accent);}
.af-actions{display:flex;align-items:center;gap:8px;}
.af-btn{padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--fg);cursor:pointer;font-size:12px;}
.af-panel{display:none;min-height:calc(100vh - 58px);}
.af-panel.active{display:block;}
.af-meta-bar{display:flex;flex-wrap:wrap;gap:8px;padding:8px 18px;border-bottom:1px solid var(--border);font-size:12px;color:var(--muted);}
.group-chip{padding:2px 8px;border-radius:999px;background:var(--card);border:1px solid var(--border);color:var(--fg);}
#scalar-root{min-height:calc(100vh - 96px);}
.mindmap-wrap{padding:16px 20px;display:grid;gap:12px;}
.mindmap-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;}
.mindmap-canvas-wrap{width:100%;height:62vh;overflow:auto;border:1px solid var(--border);border-radius:8px;background:var(--bg);}
#mindmap-svg{display:block;min-width:100%;min-height:100%;}
.mm-edge{fill:none;stroke:var(--border);stroke-width:1.6;}
.mm-node{cursor:pointer;}
.mm-node rect{rx:6;ry:6;stroke-width:1.3;}
.mm-node text{font-size:12px;font-family:system-ui,-apple-system,sans-serif;fill:var(--fg);}
.mindmap-tree{border:1px solid var(--border);border-radius:8px;padding:14px;background:var(--card);font-size:13px;}
.mindmap-tree ul{margin:4px 0 4px 18px;padding:0;list-style:disc;}
.mindmap-node-btn{background:none;border:none;color:var(--accent);cursor:pointer;padding:2px 0;font:inherit;text-align:left;}
.drift-wrap{padding:18px 20px;}
.eval-banner{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 14px;margin-bottom:14px;border:1px solid var(--border);border-radius:8px;background:var(--card);font-size:12px;}
.eval-title{font-weight:700;color:var(--accent);margin-right:4px;}
.eval-chip{padding:2px 8px;border-radius:6px;background:var(--bg);border:1px solid var(--border);}
.kpi-row{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px;}
.kpi-card{padding:8px 14px;border:1px solid var(--border);border-radius:8px;background:var(--card);font-size:13px;}
.drift-filters{display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap;}
table.drift-table{width:100%;border-collapse:collapse;font-size:13px;}
table.drift-table th,table.drift-table td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--border);vertical-align:top;}
table.drift-table tr.drift-highlight{outline:2px solid var(--accent);background:rgba(37,99,235,0.08);}
.m{display:inline-block;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:700;color:#fff;}
.m-get{background:#0284c7}.m-post{background:#16a34a}.m-put{background:#d97706}.m-patch{background:#7c3aed}.m-delete{background:#dc2626}.m-head,.m-options,.m-trace{background:#475569}
.src-badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;}
.src-fused{background:#dcfce7;color:#166534;}
.src-doc-only{background:#fef3c7;color:#92400e;}
.src-code-only{background:#dbeafe;color:#1e40af;}
.src-unknown{background:#e5e7eb;color:#374151;}
.sev-badge{display:inline-block;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;text-transform:uppercase;margin-right:4px;}
.sev-breaking{background:#fee2e2;color:#991b1b;}
.sev-warning{background:#fef3c7;color:#92400e;}
.sev-info{background:#e0f2fe;color:#075985;}
.ok-pill{color:#15803d;font-weight:600;}
.drift-list{margin:0;padding-left:16px;color:#b91c1c;}
</style>
</head>
<body class="light-mode">
<header class="af-header">
  <div class="af-brand">
    <span>${escapeHtml(bundle.apiTitle)}</span>
    <span style="font-weight:400;color:var(--muted)">v${escapeHtml(bundle.apiVersion)}</span>
  </div>
  <nav class="af-tabs" role="tablist">
    <button type="button" class="af-tab active" data-tab="reference" role="tab" aria-selected="true">API Reference</button>
    <button type="button" class="af-tab" data-tab="mindmap" role="tab" aria-selected="false">CallGraph Mindmap</button>
    <button type="button" class="af-tab" data-tab="drift" role="tab" aria-selected="false">Fusion Drift (${driftSummary.withDrift})</button>
  </nav>
  <div class="af-actions">
    <button type="button" id="theme-toggle" class="af-btn">Theme</button>
  </div>
</header>
<div class="af-meta-bar">${localizedOverviewHtml}</div>

<section id="panel-reference" class="af-panel active" data-panel="reference">
  <div id="scalar-root"></div>
</section>

<section id="panel-mindmap" class="af-panel" data-panel="mindmap">
  <div class="mindmap-wrap">
    <div class="mindmap-toolbar">
      <button type="button" id="mm-zoom-in" class="af-btn">Zoom +</button>
      <button type="button" id="mm-zoom-out" class="af-btn">Zoom -</button>
      <button type="button" id="mm-reset" class="af-btn">Reset</button>
      <button type="button" id="mm-expand-all" class="af-btn">Expand All</button>
      <span style="font-size:12px;color:var(--muted)">Click branch nodes to fold/unfold; click endpoint nodes to inspect in Fusion Drift.</span>
    </div>
    <div class="mindmap-canvas-wrap">
      <svg id="mindmap-svg" aria-label="CallGraph Mindmap"></svg>
    </div>
    <div id="mindmap-fallback" class="mindmap-tree"></div>
  </div>
</section>

<section id="panel-drift" class="af-panel" data-panel="drift">
  <div class="drift-wrap">
    ${evalBannerHtml}
    <div class="kpi-row">
      <div class="kpi-card">Total: <strong>${driftSummary.total}</strong></div>
      <div class="kpi-card">Fused: <strong>${driftSummary.fused}</strong></div>
      <div class="kpi-card">Doc-Only: <strong>${driftSummary.docOnly}</strong></div>
      <div class="kpi-card">Code-Only: <strong>${driftSummary.codeOnly}</strong></div>
      <div class="kpi-card">With Drift: <strong>${driftSummary.withDrift}</strong></div>
    </div>
    <div class="drift-filters">
      <button type="button" class="af-btn drift-filter" data-filter="all">All</button>
      <button type="button" class="af-btn drift-filter" data-filter="fused">fused</button>
      <button type="button" class="af-btn drift-filter" data-filter="doc-only">doc-only</button>
      <button type="button" class="af-btn drift-filter" data-filter="code-only">code-only</button>
    </div>
    <table class="drift-table">
      <thead><tr><th>Endpoint</th><th>Summary</th><th>Source</th><th>Code Intelligence</th><th>Drift</th></tr></thead>
      <tbody>${driftRowsHtml}</tbody>
    </table>
  </div>
</section>

<script id="apiforge-fusion-payload" type="application/json">${safeJsonForScript({
    spec: localizedSpec,
    mindmap: mindmapTree,
    driftSummary,
    evalSummary: options.evalSummary ?? null,
  })}</script>
<script>${escapeInlineScript(assets.scalarJs)}</script>
<script>
(function(){
  var payloadEl = document.getElementById('apiforge-fusion-payload');
  var payload = payloadEl ? JSON.parse(payloadEl.textContent || '{}') : {};

  function activateTab(name){
    document.querySelectorAll('.af-tab').forEach(function(btn){
      var on = btn.getAttribute('data-tab') === name;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.af-panel').forEach(function(panel){
      panel.classList.toggle('active', panel.getAttribute('data-panel') === name);
    });
    if(name === 'mindmap'){ renderMindmapOnce(); }
  }

  function focusOperation(operationId){
    if(!operationId){ activateTab('reference'); return; }
    activateTab('drift');
    document.querySelectorAll('table.drift-table tbody tr').forEach(function(row){
      var match = row.getAttribute('data-operation-id') === operationId;
      row.classList.toggle('drift-highlight', match);
      if(match){
        row.style.display = '';
        if(typeof row.scrollIntoView === 'function'){ row.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      }
    });
  }

  document.querySelectorAll('.af-tab').forEach(function(btn){
    btn.addEventListener('click', function(){
      activateTab(btn.getAttribute('data-tab') || 'reference');
    });
  });

  var toggle = document.getElementById('theme-toggle');
  if(toggle){
    toggle.addEventListener('click', function(){
      var cur = document.documentElement.getAttribute('data-theme') || 'light';
      var next = cur === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      document.body.classList.toggle('dark-mode', next === 'dark');
      document.body.classList.toggle('light-mode', next === 'light');
    });
  }

  document.querySelectorAll('.drift-filter').forEach(function(btn){
    btn.addEventListener('click', function(){
      var f = btn.getAttribute('data-filter') || 'all';
      document.querySelectorAll('table.drift-table tbody tr').forEach(function(row){
        var src = row.getAttribute('data-source') || '';
        row.style.display = (f === 'all' || src === f) ? '' : 'none';
      });
    });
  });

  if(window.Scalar && typeof window.Scalar.createApiReference === 'function'){
    try{
      window.Scalar.createApiReference('#scalar-root', {
        content: payload.spec,
        theme: 'default',
        darkMode: false
      });
    }catch(_e){}
  }

  var mindmapRendered = false;
  var mmScale = 1;
  var collapsedIds = {};

  function nodeColors(node){
    var m = node.meta || {};
    if(m.kind === 'drift' || (m.driftCount && m.driftCount > 0 && m.source !== 'fused')){
      return { fill: '#fef2f2', stroke: '#ef4444' };
    }
    if(m.source === 'fused') return { fill: '#dcfce7', stroke: '#16a34a' };
    if(m.source === 'doc-only') return { fill: '#fef3c7', stroke: '#d97706' };
    if(m.source === 'code-only') return { fill: '#dbeafe', stroke: '#2563eb' };
    if(m.kind === 'root') return { fill: '#eff6ff', stroke: '#2563eb' };
    return { fill: 'var(--card)', stroke: 'var(--border)' };
  }

  function renderInteractiveSvgTree(root){
    var svg = document.getElementById('mindmap-svg');
    if(!svg) return;
    var NS = 'http://www.w3.org/2000/svg';
    var nodes = [];
    var edges = [];
    var rowIdx = 0;
    var colW = 240;
    var rowH = 34;

    function layout(node, depth, idPath){
      var myId = idPath;
      var hasKids = Array.isArray(node.children) && node.children.length > 0;
      var isCollapsed = Boolean(collapsedIds[myId]);
      var visibleKids = (hasKids && !isCollapsed) ? node.children : [];
      var childPositions = [];
      for(var i = 0; i < visibleKids.length; i++){
        childPositions.push(layout(visibleKids[i], depth + 1, myId + '.' + i));
      }
      var y = childPositions.length > 0
        ? (childPositions[0].y + childPositions[childPositions.length - 1].y) / 2
        : (rowIdx++ * rowH + 30);
      var x = depth * colW + 24;
      var item = { id: myId, node: node, x: x, y: y, hasKids: hasKids, isCollapsed: isCollapsed };
      nodes.push(item);
      for(var j = 0; j < childPositions.length; j++){
        edges.push({ from: item, to: childPositions[j] });
      }
      return item;
    }

    layout(root, 0, '0');
    var maxX = 480;
    var maxY = Math.max(240, rowIdx * rowH + 60);
    for(var k = 0; k < nodes.length; k++){
      if(nodes[k].x + 220 > maxX) maxX = nodes[k].x + 220;
    }

    svg.setAttribute('width', String(Math.round(maxX * mmScale)));
    svg.setAttribute('height', String(Math.round(maxY * mmScale)));
    svg.setAttribute('viewBox', '0 0 ' + maxX + ' ' + maxY);
    while(svg.firstChild){ svg.removeChild(svg.firstChild); }

    edges.forEach(function(e){
      var p = document.createElementNS(NS, 'path');
      var x1 = e.from.x + 190;
      var y1 = e.from.y;
      var x2 = e.to.x;
      var y2 = e.to.y;
      var mx = (x1 + x2) / 2;
      p.setAttribute('class', 'mm-edge');
      p.setAttribute('d', 'M' + x1 + ',' + y1 + ' C' + mx + ',' + y1 + ' ' + mx + ',' + y2 + ' ' + x2 + ',' + y2);
      svg.appendChild(p);
    });

    nodes.forEach(function(item){
      var g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'mm-node');
      g.setAttribute('transform', 'translate(' + item.x + ',' + (item.y - 13) + ')');
      var colors = nodeColors(item.node);
      var rect = document.createElementNS(NS, 'rect');
      rect.setAttribute('width', '190');
      rect.setAttribute('height', '26');
      rect.setAttribute('fill', colors.fill);
      rect.setAttribute('stroke', colors.stroke);
      g.appendChild(rect);

      var txt = document.createElementNS(NS, 'text');
      txt.setAttribute('x', '8');
      txt.setAttribute('y', '17');
      var label = String(item.node.content || '');
      if(item.hasKids){ label = (item.isCollapsed ? '[+] ' : '[-] ') + label; }
      if(label.length > 26){ label = label.slice(0, 25) + '…'; }
      txt.textContent = label;
      g.appendChild(txt);

      g.addEventListener('click', function(){
        if(item.node.meta && item.node.meta.operationId){
          focusOperation(item.node.meta.operationId);
        }else if(item.hasKids){
          collapsedIds[item.id] = !collapsedIds[item.id];
          renderInteractiveSvgTree(root);
        }
      });
      svg.appendChild(g);
    });
  }

  function renderTreeFallback(node){
    var li = document.createElement('li');
    if(node.meta && node.meta.operationId){
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mindmap-node-btn';
      btn.textContent = node.content || '';
      btn.addEventListener('click', function(){ focusOperation(node.meta.operationId); });
      li.appendChild(btn);
    }else{
      var span = document.createElement('span');
      span.textContent = node.content || '';
      li.appendChild(span);
    }
    if(Array.isArray(node.children) && node.children.length > 0){
      var ul = document.createElement('ul');
      node.children.forEach(function(child){ ul.appendChild(renderTreeFallback(child)); });
      li.appendChild(ul);
    }
    return li;
  }

  function renderMindmapOnce(){
    var tree = payload.mindmap;
    if(!tree) return;
    if(!mindmapRendered){
      mindmapRendered = true;
      var fb = document.getElementById('mindmap-fallback');
      if(fb){
        var ul = document.createElement('ul');
        ul.appendChild(renderTreeFallback(tree));
        fb.innerHTML = '';
        fb.appendChild(ul);
      }
      var zi = document.getElementById('mm-zoom-in');
      var zo = document.getElementById('mm-zoom-out');
      var zr = document.getElementById('mm-reset');
      var ze = document.getElementById('mm-expand-all');
      if(zi) zi.addEventListener('click', function(){ mmScale = Math.min(2.5, mmScale + 0.2); renderInteractiveSvgTree(tree); });
      if(zo) zo.addEventListener('click', function(){ mmScale = Math.max(0.5, mmScale - 0.2); renderInteractiveSvgTree(tree); });
      if(zr) zr.addEventListener('click', function(){ mmScale = 1; renderInteractiveSvgTree(tree); });
      if(ze) ze.addEventListener('click', function(){ collapsedIds = {}; renderInteractiveSvgTree(tree); });
    }
    renderInteractiveSvgTree(tree);
  }
})();
</script>
</body>
</html>`;

  const hasExternalCdn = /<(script|link)\b[^>]+(src|href)=["']https?:\/\//i.test(html);

  return {
    html,
    groupCount: groups.length,
    endpointCount: bundle.endpoints.length,
    groups,
    assertionsPassed:
      !hasExternalCdn &&
      groups.length > 0 &&
      bundle.endpoints.length === groups.reduce((acc, g) => acc + g.count, 0),
    contentHash: computeContentHash(html),
    renderer: "scalar",
    driftSummary,
    hasMindmap,
  };
}
