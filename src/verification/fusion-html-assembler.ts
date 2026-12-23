import type {
  ApiSpecIR,
  ApiSpecOperation,
  ApiSpecSourceKind,
} from "../ir/api-spec-ir.js";
import { computeContentHash } from "../ir/hash.js";
import { resolveGroupForEndpoint } from "./endpoint-group.js";
import {
  type FusionHtmlAssets,
  loadLocalFusionAssets,
  safeJsonForScript,
} from "./fusion-html/fusion-html-assets.js";
import {
  buildAutoMindmapTree,
  type NormalizedMindmapNode,
  normalizeExternalMindmap,
} from "./fusion-html/fusion-html-mindmap.js";
import {
  type FusionDriftEntry,
  type FusionDriftSummary,
  renderFusionDocumentHtml,
} from "./fusion-html/fusion-html-template.js";
import { buildOfflinePreviewHtml, resolveLocalizedText } from "./preview-builder.js";
import {
  DEFAULT_PREVIEW_BASE_URL,
  type MockBundle,
  type PreviewBuildResult,
  type PreviewCategoryMap,
} from "./types.js";

export {
  type FusionDriftEntry,
  type FusionDriftSummary,
  type FusionHtmlAssets,
  loadLocalFusionAssets,
  type NormalizedMindmapNode,
  normalizeExternalMindmap,
  safeJsonForScript,
};

export type PreviewRenderer = "scalar" | "basic";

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
      const source: ApiSpecSourceKind | "unknown" = op["x-spec2agent-source"] ?? "unknown";
      if (source === "doc-only") docOnly += 1;
      else if (source === "code-only") codeOnly += 1;
      else if (source === "fused") fused += 1;
      else unknown += 1;

      const drifts = op["x-spec2agent-drift"] ?? [];
      const driftItems = op["x-spec2agent-drift-items"] ?? [];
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

  const html = renderFusionDocumentHtml({
    lang,
    apiTitle: bundle.apiTitle,
    apiVersion: bundle.apiVersion,
    scalarJs: assets.scalarJs,
    ...(assets.scalarCss ? { scalarCss: assets.scalarCss } : {}),
    groups,
    localizedSpec,
    mindmapTree,
    driftEntries,
    driftSummary,
    evalSummary: options.evalSummary,
  });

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
