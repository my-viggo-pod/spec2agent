import type { EndpointMockSet, PreviewCategoryMap } from "./types.js";

/**
 * 解析端点归属导航分组（供 preview-builder 与 fusion-html-assembler 共享，消除跨文件重复）
 */
export function resolveGroupForEndpoint(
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
