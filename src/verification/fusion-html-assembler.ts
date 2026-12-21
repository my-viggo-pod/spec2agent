import fsSync from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ApiSpecIR, ApiSpecOperation, ApiSpecSourceKind } from "../ir/api-spec-ir.js";
import { computeContentHash } from "../ir/hash.js";
import { buildOfflinePreviewHtml, resolveLocalizedText } from "./preview-builder.js";
import {
  DEFAULT_PREVIEW_BASE_URL,
  type EndpointMockSet,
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
  // 1. Try resolving package.json directly when exported
  try {
    return path.dirname(require.resolve(`${pkgName}/package.json`));
  } catch {
    // Fallback when package.json is not listed in package exports
  }
  // 2. Try resolving main entry and walking up to package root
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
  // 3. Walk up from module directory and process.cwd() for node_modules/<pkgName>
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
 * 从本地 node_modules 读取 Scalar 与 Markmap 预构建浏览器资产（零网络、零 CDN）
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
    "dist/styles/standalone.css",
    "dist/style.css",
  ]);
  const markmapJs =
    readPackageFile("@markmap/view", ["dist/browser/index.js"]) ??
    readPackageFile("markmap-view", ["dist/browser/index.js"]);
  const d3Js = readPackageFile("d3", ["dist/d3.min.js", "dist/d3.js"]);
  cachedAssets = {
    scalarJs,
    ...(scalarCss ? { scalarCss } : {}),
    ...(markmapJs ? { markmapJs } : {}),
    ...(d3Js ? { d3Js } : {}),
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

function resolveGroupForEndpoint(
  ep: EndpointMockSet,
  category?: PreviewCategoryMap,
): { slug: string; title: string } {
  if (category?.mapping) {
    const mapped = category.mapping[ep.operationId] ?? category.mapping[ep.tag];
    if (mapped) {
      const title = category.groups?.[mapped]?.title ?? mapped;
      return { slug: mapped, title };
    }
  }
  if (category?.groups) {
    for (const [slug, cfg] of Object.entries(category.groups)) {
      if (cfg.items?.includes(ep.operationId) || cfg.items?.includes(ep.tag)) {
        return { slug, title: cfg.title ?? slug };
      }
    }
  }
  const slug = ep.tag.toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "default";
  return { slug, title: ep.tag || "default" };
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
      if (drifts.length > 0) withDrift += 1;

      const operationId =
        op.operationId ?? `${method}_${urlPath.replace(/[^a-zA-Z0-9]+/g, "_")}`;
      entries.push({
        method: method.toUpperCase(),
        path: urlPath,
        operationId,
        summary: resolveLocalizedText(op.summary, lang),
        source,
        drifts,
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

interface MindmapNode {
  content: string;
  children?: MindmapNode[];
  meta?: { operationId?: string; method?: string; path?: string };
}

function normalizeExternalMindmap(raw: unknown, fallbackTitle: string): MindmapNode {
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.content === "string") {
      return rec as unknown as MindmapNode;
    }
    if (typeof rec.label === "string" || typeof rec.title === "string" || typeof rec.name === "string") {
      const label = String(rec.label ?? rec.title ?? rec.name);
      const rawChildren = Array.isArray(rec.children) ? rec.children : [];
      return {
        content: label,
        ...(rawChildren.length > 0
          ? { children: rawChildren.map((c) => normalizeExternalMindmap(c, "Node")) }
          : {}),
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

function buildAutoMindmapTree(spec: ApiSpecIR, entries: readonly FusionDriftEntry[]): MindmapNode {
  const byTag = new Map<string, MindmapNode[]>();
  for (const entry of entries) {
    const pathItem = spec.paths[entry.path];
    const op = pathItem?.[entry.method.toLowerCase() as (typeof HTTP_METHODS)[number]];
    const tag = op?.tags?.[0] ?? "default";
    const children: MindmapNode[] = [];
    if (entry.sourceRef) {
      children.push({ content: `source: ${entry.sourceRef}` });
    }
    if (entry.callers.length > 0) {
      children.push({
        content: `callers (${entry.callers.length})`,
        children: entry.callers.map((c) => ({ content: c })),
      });
    }
    if (entry.callees.length > 0) {
      children.push({
        content: `callees (${entry.callees.length})`,
        children: entry.callees.map((c) => ({ content: c })),
      });
    }
    if (entry.drifts.length > 0) {
      children.push({
        content: `drift (${entry.drifts.length})`,
        children: entry.drifts.map((d) => ({ content: d })),
      });
    }
    const list = byTag.get(tag) ?? [];
    list.push({
      content: `[${entry.method}] ${entry.path}${entry.source !== "unknown" ? ` (${entry.source})` : ""}`,
      ...(children.length > 0 ? { children } : {}),
      meta: { operationId: entry.operationId, method: entry.method, path: entry.path },
    });
    byTag.set(tag, list);
  }

  return {
    content: `${spec.info.title} v${spec.info.version}`,
    children: [...byTag.entries()].map(([tag, nodes]) => ({
      content: tag,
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

/**
 * 构建 C15 Scalar + Markmap 三视图零 CDN 单文件离线融合 preview.html。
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
  const hasMindmap = options.mindmap !== undefined || driftEntries.some((e) => e.callers.length > 0 || e.callees.length > 0);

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
        entry.drifts.length > 0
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
        `<td><span class="src-badge ${badgeClass}">${escapeHtml(entry.source)}</span></td>` +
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
.mindmap-wrap{padding:16px 20px;display:grid;gap:16px;}
#mindmap-svg{width:100%;height:70vh;border:1px solid var(--border);border-radius:8px;background:var(--bg);}
.mindmap-tree{border:1px solid var(--border);border-radius:8px;padding:14px;background:var(--card);font-size:13px;}
.mindmap-tree ul{margin:4px 0 4px 18px;padding:0;list-style:disc;}
.mindmap-node-btn{background:none;border:none;color:var(--accent);cursor:pointer;padding:2px 0;font:inherit;text-align:left;}
.drift-wrap{padding:18px 20px;}
.kpi-row{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px;}
.kpi-card{padding:8px 14px;border:1px solid var(--border);border-radius:8px;background:var(--card);font-size:13px;}
.drift-filters{display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap;}
table.drift-table{width:100%;border-collapse:collapse;font-size:13px;}
table.drift-table th,table.drift-table td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--border);vertical-align:top;}
.m{display:inline-block;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:700;color:#fff;}
.m-get{background:#0284c7}.m-post{background:#16a34a}.m-put{background:#d97706}.m-patch{background:#7c3aed}.m-delete{background:#dc2626}.m-head,.m-options,.m-trace{background:#475569}
.src-badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;}
.src-fused{background:#dcfce7;color:#166534;}
.src-doc-only{background:#fef3c7;color:#92400e;}
.src-code-only{background:#dbeafe;color:#1e40af;}
.src-unknown{background:#e5e7eb;color:#374151;}
.ok-pill{color:#15803d;font-weight:600;}
.drift-list{margin:0;padding-left:16px;color:#b91c1c;}
</style>
</head>
<body>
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
    <svg id="mindmap-svg" aria-label="CallGraph Mindmap"></svg>
    <div id="mindmap-fallback" class="mindmap-tree"></div>
  </div>
</section>

<section id="panel-drift" class="af-panel" data-panel="drift">
  <div class="drift-wrap">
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
${assets.d3Js ? `<script>${escapeInlineScript(assets.d3Js)}</script>` : ""}
${assets.markmapJs ? `<script>${escapeInlineScript(assets.markmapJs)}</script>` : ""}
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

  document.querySelectorAll('.af-tab').forEach(function(btn){
    btn.addEventListener('click', function(){
      activateTab(btn.getAttribute('data-tab') || 'reference');
    });
  });

  var toggle = document.getElementById('theme-toggle');
  if(toggle){
    toggle.addEventListener('click', function(){
      var cur = document.documentElement.getAttribute('data-theme') || 'light';
      document.documentElement.setAttribute('data-theme', cur === 'light' ? 'dark' : 'light');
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
  function renderTreeFallback(node){
    var li = document.createElement('li');
    if(node.meta && node.meta.operationId){
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mindmap-node-btn';
      btn.textContent = node.content || '';
      btn.addEventListener('click', function(){ activateTab('reference'); });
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
    if(mindmapRendered) return;
    mindmapRendered = true;
    var tree = payload.mindmap;
    if(!tree) return;
    var svg = document.getElementById('mindmap-svg');
    if(svg && window.markmap && window.markmap.Markmap && window.d3){
      try{
        window.markmap.Markmap.create(svg, null, tree);
      }catch(_e){}
    }
    var fb = document.getElementById('mindmap-fallback');
    if(fb){
      var ul = document.createElement('ul');
      ul.appendChild(renderTreeFallback(tree));
      fb.innerHTML = '';
      fb.appendChild(ul);
    }
  }
})();
</script>
</body>
</html>`;

  return {
    html,
    groupCount: groups.length,
    endpointCount: bundle.endpoints.length,
    groups,
    assertionsPassed:
      groups.length > 0 &&
      bundle.endpoints.length === groups.reduce((acc, g) => acc + g.count, 0),
    contentHash: computeContentHash(html),
    renderer: "scalar",
    driftSummary,
    hasMindmap,
  };
}
