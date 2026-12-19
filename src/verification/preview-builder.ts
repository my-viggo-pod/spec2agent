import { WireError } from "../core/exit-codes.js";
import { computeContentHash } from "../ir/hash.js";
import {
  DEFAULT_PREVIEW_BASE_URL,
  type EndpointMockSet,
  type MockBundle,
  type PreviewBuildResult,
  type PreviewCategoryMap,
} from "./types.js";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 解析 @zh / @en 多语言描述：按 lang 优先匹配，缺失时自动回退另一语种或原文
 */
export function resolveLocalizedText(
  raw: string | undefined,
  lang: "zh" | "en",
): string {
  if (!raw || raw.trim().length === 0) return "";
  const zhMatch = /@zh\s+([\s\S]*?)(?=@en\b|$)/i.exec(raw);
  const enMatch = /@en\s+([\s\S]*?)(?=@zh\b|$)/i.exec(raw);
  const zh = zhMatch?.[1]?.trim();
  const en = enMatch?.[1]?.trim();
  if (!zh && !en) return raw.trim();
  return lang === "zh" ? (zh || en || raw.trim()) : (en || zh || raw.trim());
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

/**
 * 构建单文件完全离线 preview.html（CSS/JS 内联、零外部 CDN、双主题、tag/category.json 导航、Try-It 调试与生成后计数断言）
 */
export function buildOfflinePreviewHtml(
  bundle: MockBundle,
  options: {
    readonly lang?: "zh" | "en";
    readonly category?: PreviewCategoryMap;
    readonly defaultBaseUrl?: string;
  } = {},
): PreviewBuildResult {
  const lang = options.lang ?? "zh";
  const baseUrl = options.defaultBaseUrl ?? DEFAULT_PREVIEW_BASE_URL;

  const groupMap = new Map<string, { slug: string; title: string; items: EndpointMockSet[] }>();
  for (const ep of bundle.endpoints) {
    const g = resolveGroupForEndpoint(ep, options.category);
    const existing = groupMap.get(g.slug);
    if (existing) existing.items.push(ep);
    else groupMap.set(g.slug, { slug: g.slug, title: g.title, items: [ep] });
  }

  const groups = [...groupMap.values()];
  const sidebarHtml = groups
    .map(
      (g) =>
        `<section class="nav-group" data-group="${escapeHtml(g.slug)}">` +
        `<h3>${escapeHtml(g.title)} <span class="badge">${g.items.length}</span></h3>` +
        `<ul>` +
        g.items
          .map(
            (ep) =>
              `<li data-endpoint-nav="${escapeHtml(ep.operationId)}">` +
              `<a href="#op-${escapeHtml(ep.operationId)}">` +
              `<span class="m m-${escapeHtml(ep.method.toLowerCase())}">${escapeHtml(ep.method)}</span> ` +
              `<span class="p">${escapeHtml(ep.path)}</span></a></li>`,
          )
          .join("") +
        `</ul></section>`,
    )
    .join("\n");

  const cardsHtml = groups
    .map((g) =>
      g.items
        .map((ep) => {
          const summary = resolveLocalizedText(ep.summary, lang);
          const desc = resolveLocalizedText(ep.description, lang);
          const okScenario = ep.scenarios[0];
          const paramsRows = ep.parameters
            .map(
              (p) =>
                `<tr><td><code>${escapeHtml(p.name)}</code></td><td>${escapeHtml(p.in)}</td>` +
                `<td>${p.required ? "yes" : "no"}</td><td><code>${escapeHtml(String(p.schema.type ?? "any"))}</code></td></tr>`,
            )
            .join("");
          return (
            `<article class="ep-card" id="op-${escapeHtml(ep.operationId)}" data-endpoint-card="${escapeHtml(ep.operationId)}" data-group="${escapeHtml(g.slug)}">` +
            `<header><span class="m m-${escapeHtml(ep.method.toLowerCase())}">${escapeHtml(ep.method)}</span> ` +
            `<code>${escapeHtml(ep.path)}</code> <span class="opid">${escapeHtml(ep.operationId)}</span></header>` +
            (summary ? `<p class="summary">${escapeHtml(summary)}</p>` : "") +
            (desc ? `<p class="desc">${escapeHtml(desc)}</p>` : "") +
            (paramsRows
              ? `<h4>Parameters</h4><table><thead><tr><th>Name</th><th>In</th><th>Req</th><th>Type</th></tr></thead><tbody>${paramsRows}</tbody></table>`
              : "") +
            `<div class="try-it">` +
            `<input class="try-url" aria-label="Request URL for ${escapeHtml(ep.operationId)}" value="${escapeHtml(baseUrl + ep.path)}" />` +
            `<select class="try-prefer" aria-label="Mock response status for ${escapeHtml(ep.operationId)}"><option value="">200 Mock</option><option value="code=400">4xx Mock</option><option value="code=500">5xx Mock</option></select>` +
            `<button type="button" class="try-btn" data-try-method="${escapeHtml(ep.method)}">Try It</button>` +
            `<pre class="try-out">${escapeHtml(JSON.stringify(okScenario?.body ?? {}, null, 2))}</pre>` +
            `</div></article>`
          );
        })
        .join("\n"),
    )
    .join("\n");

  const html = `<!DOCTYPE html>
<html lang="${lang}" data-theme="light" data-group-count="${groups.length}" data-endpoint-count="${bundle.endpointCount}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src http: https:;" />
<title>${escapeHtml(bundle.apiTitle)} (${escapeHtml(bundle.apiVersion)}) - ApiForge Preview</title>
<style>
:root{--bg:#f8fafc;--fg:#0f172a;--card:#ffffff;--border:#e2e8f0;--muted:#475569;--accent:#2563eb;}
html[data-theme="dark"]{--bg:#0f172a;--fg:#f1f5f9;--card:#1e293b;--border:#334155;--muted:#94a3b8;--accent:#60a5fa;}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--fg);display:flex;min-height:100vh}
aside{width:280px;border-right:1px solid var(--border);padding:16px;background:var(--card);overflow:auto}
main{flex:1;padding:24px;overflow:auto;max-width:960px}
.topbar{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px}
.nav-group ul{list-style:none;padding:0;margin:0 0 12px}.nav-group li{margin:4px 0}.nav-group a{color:var(--fg);text-decoration:none;font-size:13px}
.ep-card{background:var(--card);border:1px solid var(--border);border-radius:8px;padding:16px;margin-bottom:16px}
.m{display:inline-block;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:700;color:#fff}
.m-get{background:#0284c7}.m-post{background:#16a34a}.m-put{background:#d97706}.m-patch{background:#7c3aed}.m-delete{background:#dc2626}.m-head,.m-options,.m-trace{background:#64748b}
table{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0}th,td{border:1px solid var(--border);padding:6px;text-align:left}
.try-it{margin-top:10px;display:flex;flex-wrap:wrap;gap:6px}.try-url{flex:1;min-width:220px;padding:6px;border:1px solid var(--border);background:var(--bg);color:var(--fg)}
.try-out{width:100%;background:var(--bg);border:1px solid var(--border);padding:10px;overflow:auto;font-size:12px}
button{background:var(--accent);color:#fff;border:none;border-radius:4px;padding:6px 12px;cursor:pointer}
</style>
</head>
<body>
<aside>
  <div class="topbar"><strong>${escapeHtml(bundle.apiTitle)}</strong><button type="button" id="theme-toggle">Theme</button></div>
  <input id="filter-input" aria-label="Filter endpoints" placeholder="Filter endpoints..." style="width:100%;padding:6px;margin-bottom:12px" />
  ${sidebarHtml}
</aside>
<main>
  <h1>${escapeHtml(bundle.apiTitle)} <small>v${escapeHtml(bundle.apiVersion)}</small></h1>
  <p>Groups: ${groups.length} | Endpoints: ${bundle.endpointCount} | Offline Single-File Preview</p>
  ${cardsHtml}
</main>
<script>
document.getElementById('theme-toggle').addEventListener('click',function(){
  var h=document.documentElement;
  h.setAttribute('data-theme',h.getAttribute('data-theme')==='dark'?'light':'dark');
});
document.getElementById('filter-input').addEventListener('input',function(e){
  var q=(e.target.value||'').toLowerCase();
  document.querySelectorAll('[data-endpoint-nav]').forEach(function(li){
    li.style.display=li.textContent.toLowerCase().indexOf(q)>=0?'':'none';
  });
});
document.addEventListener('click',async function(e){
  var btn=e.target&&e.target.closest?e.target.closest('.try-btn'):null;
  if(!btn)return;
  var method=btn.getAttribute('data-try-method')||'GET';
  var box=btn.parentElement;
  var url=box.querySelector('.try-url').value;
  var prefer=box.querySelector('.try-prefer').value;
  var out=box.querySelector('.try-out');
  var headers={'Accept':'application/json'};
  if(prefer)headers['Prefer']=prefer;
  try{
    var parsed=new URL(url);
    if(parsed.protocol!=='http:'&&parsed.protocol!=='https:'){throw new Error('Only http(s) URLs are allowed');}
    var res=await fetch(parsed.toString(),{method:method,headers:headers});
    var txt=await res.text();
    out.textContent='HTTP '+res.status+'\\n'+txt;
  }catch(err){out.textContent='Request error: '+String(err);}
});
</script>
</body>
</html>
`;

  // 生成后分组/端点数量与零外部 CDN 断言校验（吸收 ts2html CI 断言防线）
  const renderedGroups = (html.match(/class="nav-group"/g) ?? []).length;
  const renderedCards = (html.match(/class="ep-card"/g) ?? []).length;
  const hasExternalCdn = /<(script|link)\b[^>]+(src|href)=["']https?:\/\//i.test(html);
  if (renderedGroups !== groups.length || renderedCards !== bundle.endpointCount || hasExternalCdn) {
    throw new WireError(
      "INTERNAL_ERROR",
      `Preview self-assertion failed (groups=${renderedGroups}/${groups.length}, endpoints=${renderedCards}/${bundle.endpointCount}, externalCdn=${hasExternalCdn})`,
    );
  }

  return {
    html,
    groupCount: groups.length,
    endpointCount: bundle.endpointCount,
    groups: groups.map((g) => ({ slug: g.slug, title: g.title, count: g.items.length })),
    assertionsPassed: true,
    contentHash: computeContentHash(html),
  };
}
