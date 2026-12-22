#!/usr/bin/env node
/**
 * Builds a self-contained single-file HTML preview (spec2agent-landing.html)
 * that embeds BOTH #view-index and #view-playground so every ./playground.html
 * link and ?cmd=<id> deep-link works seamlessly inside Canvas or offline file://
 * without needing sibling HTML files.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEBSITE_DIR = path.resolve(__dirname, "..");
const DIST_DIR = path.join(WEBSITE_DIR, "dist");
const OUT_HTML =
  process.argv[2] ||
  "/working_dir/c_d1d7c890ab635c50/artifacts/file_generation/ttl=63d/output/spec2agent-landing.html";

const require = createRequire(import.meta.url);
const esbuild = require(path.join(WEBSITE_DIR, "node_modules", "esbuild"));

let indexHtml = fs.readFileSync(path.join(DIST_DIR, "index.html"), "utf8");
const pgHtml = fs.readFileSync(path.join(DIST_DIR, "playground.html"), "utf8");

// Extract <main id="view-playground">...</main> from dist/playground.html
const pgMainMatch = pgHtml.match(/<main id="view-playground"[\s\S]*?<\/main>/);
if (!pgMainMatch) {
  throw new Error("Could not find <main id=\"view-playground\"> in dist/playground.html");
}
const pgMainHidden = pgMainMatch[0].replace(
  '<main id="view-playground">',
  '<main id="view-playground" hidden>'
);

// Inject #view-playground right after </main> of #view-index
if (!indexHtml.includes("</main>")) {
  throw new Error("Could not find </main> in dist/index.html");
}
indexHtml = indexHtml.replace("</main>", () => `</main>\n\n  ${pgMainHidden}`);

// Collect compiled CSS from dist/assets
const cssFiles = fs
  .readdirSync(path.join(DIST_DIR, "assets"))
  .filter((f) => f.endsWith(".css"));
const allCss = cssFiles
  .map((f) => fs.readFileSync(path.join(DIST_DIR, "assets", f), "utf8"))
  .join("\n");

// Create virtual entry that boots index-app, playground-app, and the single-file view router
const virtualEntry = `
import "./src/scripts/index-app.js";
import "./src/scripts/playground-app.js";

document.addEventListener("DOMContentLoaded", () => {
  const viewIndex = document.getElementById("view-index");
  const viewPg = document.getElementById("view-playground");
  const footer = document.querySelector("footer");
  if (!viewIndex || !viewPg) return;

  function setActiveNav(which) {
    document.querySelectorAll('header nav a[data-i18n="nav.overview"]').forEach((a) => {
      a.classList.toggle("active", which === "index");
    });
    document.querySelectorAll('header nav a[data-i18n="nav.playground"]').forEach((a) => {
      a.classList.toggle("active", which === "playground");
    });
  }

  function showView(which, cmd) {
    const isPg = which === "playground";
    viewIndex.hidden = isPg;
    viewPg.hidden = !isPg;
    if (footer) footer.hidden = false;
    setActiveNav(which);
    // Close any open header dropdowns
    document.querySelectorAll(".nav-dropdown-panel").forEach((p) => (p.hidden = true));
    document.querySelectorAll('[aria-haspopup="menu"]').forEach((b) => b.setAttribute("aria-expanded", "false"));
    window.scrollTo({ top: 0, behavior: "instant" });
    if (isPg && cmd && typeof window.__SPEC2AGENT_SELECT_CMD__ === "function") {
      window.__SPEC2AGENT_SELECT_CMD__(cmd);
    }
    setTimeout(() => window.dispatchEvent(new Event("resize")), 40);
  }

  document.addEventListener("click", (e) => {
    const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    const href = a.getAttribute("href") || "";
    if (href.startsWith("./playground.html")) {
      e.preventDefault();
      let cmd = null;
      try {
        const q = href.includes("?") ? href.slice(href.indexOf("?")) : "";
        cmd = new URLSearchParams(q).get("cmd");
      } catch {}
      showView("playground", cmd);
    } else if (href.startsWith("./index.html")) {
      e.preventDefault();
      showView("index", null);
    } else if (href.startsWith("#") && !viewPg.hidden) {
      // If user clicks an index-page anchor (e.g. #capabilities-section) from footer while in playground
      const targetEl = document.getElementById(href.slice(1));
      if (targetEl && viewIndex.contains(targetEl)) {
        e.preventDefault();
        showView("index", null);
        setTimeout(() => targetEl.scrollIntoView({ behavior: "smooth" }), 30);
      }
    }
  });
});
`;

const bundled = await esbuild.build({
  stdin: {
    contents: virtualEntry,
    resolveDir: WEBSITE_DIR,
    loader: "js"
  },
  bundle: true,
  minify: true,
  format: "iife",
  write: false,
  loader: { ".css": "empty", ".json": "json" }
});

const jsCode = bundled.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
// Syntax self-check before embedding
new Function(jsCode);

// Strip external stylesheet, modulepreload, and Vite module script tags
indexHtml = indexHtml.replace(/<link[^>]+rel="stylesheet"[^>]+href="\.\/assets\/[^"]+"[^>]*>/g, "");
indexHtml = indexHtml.replace(/<link[^>]+rel="modulepreload"[^>]*>/g, "");
indexHtml = indexHtml.replace(/<script[^>]+type="module"[^>]+src="\.\/assets\/[^"]+"[^>]*><\/script>/g, "");

// Inline favicon SVG
const favSvg = fs.readFileSync(path.join(DIST_DIR, "favicon.svg"), "utf8");
indexHtml = indexHtml.replace('href="./favicon.svg"', () => `href="data:image/svg+xml,${encodeURIComponent(favSvg)}"`);

// Inline CSS & JS using function replacers (zero $& expansion risk)
indexHtml = indexHtml.replace("</head>", () => `<style>${allCss}</style>\n</head>`);
indexHtml = indexHtml.replace("</body>", () => `<script>${jsCode}</script>\n</body>`);

fs.mkdirSync(path.dirname(OUT_HTML), { recursive: true });
fs.writeFileSync(OUT_HTML, indexHtml, "utf8");

const openCount = (indexHtml.match(/<script\b/gi) || []).length;
const closeCount = (indexHtml.match(/<\/script>/gi) || []).length;
if (openCount !== 2 || closeCount !== 2) {
  throw new Error(`Unexpected script tag count: open=${openCount}, close=${closeCount}`);
}

console.log(`Built unified dual-view preview: ${OUT_HTML} (${indexHtml.length} bytes, script tags ${openCount}/${closeCount})`);
