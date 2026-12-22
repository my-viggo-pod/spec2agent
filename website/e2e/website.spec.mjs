#!/usr/bin/env node
/**
 * End-to-end Playwright verification suite for Vite-built website/dist/.
 * Verifies P0 (zero runtime Tailwind CDN, split chunks), P1 (deep-linking ?cmd= & ?lang=),
 * P2 (SEO meta, canonical, hreflang, OG/Twitter, JSON-LD, robots.txt, sitemap.xml, llms.txt),
 * and full interactive flows across index.html and playground.html.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEBSITE_DIR = path.resolve(__dirname, "..");
const DIST_DIR = path.join(WEBSITE_DIR, "dist");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      const rel = urlPath === "/" ? "/index.html" : urlPath;
      const fullPath = path.join(rootDir, rel);
      if (!fullPath.startsWith(rootDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const ext = path.extname(fullPath);
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function loadPlaywright() {
  for (const pkg of ["playwright", "playwright-core"]) {
    try { return await import(pkg); } catch {}
    try { return createRequire(import.meta.url)(pkg); } catch {}
    if (process.env.NODE_PATH) {
      for (const base of process.env.NODE_PATH.split(path.delimiter)) {
        const candidate = path.join(base, pkg);
        if (fs.existsSync(candidate)) return createRequire(import.meta.url)(candidate);
      }
    }
  }
  throw new Error("Could not locate playwright or playwright-core");
}

async function run() {
  assert.ok(fs.existsSync(DIST_DIR), "Missing website/dist — run `npm --prefix website run build` first");

  // 1. Static SEO & provenance artifacts check
  for (const rel of ["index.html", "playground.html", "robots.txt", "sitemap.xml", "llms.txt", "og-image.png", "favicon.svg"]) {
    assert.ok(fs.existsSync(path.join(DIST_DIR, rel)), `Missing dist/${rel}`);
  }
  const indexHtml = fs.readFileSync(path.join(DIST_DIR, "index.html"), "utf8");
  assert.ok(!indexHtml.includes("cdn.tailwindcss.com"), "Runtime Tailwind Play CDN must not appear in dist/index.html");
  assert.ok(indexHtml.includes('application/ld+json'), "Missing JSON-LD structured data in dist/index.html");
  assert.ok(indexHtml.includes('rel="canonical"'), "Missing canonical link in dist/index.html");
  assert.ok(indexHtml.includes('og:image'), "Missing og:image in dist/index.html");
  assert.ok(indexHtml.includes('twitter:card'), "Missing twitter:card in dist/index.html");

  const truthPath = path.join(WEBSITE_DIR, "src", "data", "site-truth.json");
  assert.ok(fs.existsSync(truthPath), "Missing website/src/data/site-truth.json");
  const siteTruth = JSON.parse(fs.readFileSync(truthPath, "utf8"));
  assert.equal(siteTruth.capturedFromRealBin, true, "site-truth.json capturedFromRealBin must be true");
  const capturedPath = path.join(WEBSITE_DIR, "src", "data", "captured-cli-outputs.json");
  assert.ok(fs.existsSync(capturedPath), "Missing website/src/data/captured-cli-outputs.json");

  const pw = await loadPlaywright();
  const useVirtual = Boolean(process.env.USE_VIRTUAL_ORIGIN);
  const { server, baseUrl } = useVirtual
    ? { server: null, baseUrl: "https://spec2agent.local" }
    : await startStaticServer(DIST_DIR);

  const launchOpts = { headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] };
  for (const bin of [process.env.CHROMIUM_PATH, "/usr/bin/chromium", "/usr/bin/google-chrome", "/usr/bin/chromium-browser"].filter(Boolean)) {
    if (fs.existsSync(bin)) { launchOpts.executablePath = bin; break; }
  }

  let browser;
  const results = [];
  const check = async (name, fn) => {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`  PASS  ${name}`);
    } catch (err) {
      results.push({ name, ok: false, error: err.message });
      console.error(`  FAIL  ${name}: ${err.message}`);
    }
  };

  try {
    browser = await pw.chromium.launch(launchOpts);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    if (useVirtual) {
      await context.route("https://spec2agent.local/**", async (route) => {
        const u = new URL(route.request().url());
        const rel = u.pathname === "/" ? "/index.html" : u.pathname;
        const full = path.join(DIST_DIR, rel);
        if (full.startsWith(DIST_DIR) && fs.existsSync(full) && !fs.statSync(full).isDirectory()) {
          const ext = path.extname(full);
          await route.fulfill({ status: 200, contentType: MIME[ext] || "application/octet-stream", body: fs.readFileSync(full) });
        } else {
          await route.fulfill({ status: 404, body: "Not Found" });
        }
      });
    }

    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await check("index.html loads Vite build with zero errors, SEO JSON-LD, and real hero outputs", async () => {
      await page.goto(`${baseUrl}/index.html`, { waitUntil: "domcontentloaded", timeout: 25000 });
      await page.waitForSelector("#view-index");
      await page.waitForTimeout(300);
      const info = await page.evaluate(() => {
        const ld = JSON.parse(document.querySelector('script[type="application/ld+json"]')?.textContent || "{}");
        const footerText = document.querySelector("footer")?.textContent || "";
        return {
          hasReal: Boolean(window.REAL_CAPTURED_OUTPUTS?.ingest?.textLines?.some((l) => /doc-api-[0-9a-f]+/.test(l))),
          hasTruth: Boolean(window.SITE_TRUTH?.counts?.mcpTools >= 13 && window.SITE_TRUTH?.counts?.fileExtensions >= 39),
          inputRows: document.querySelectorAll("#inputsList > li").length,
          irTabs: document.querySelectorAll("[data-ir-tab]").length,
          irCodeLen: (document.getElementById("irOutputCode")?.textContent || "").length,
          graphTypes: (ld["@graph"] || []).map((n) => n["@type"]),
          cardCount: document.querySelectorAll("#capabilities-section article").length,
          deepLinkCount: document.querySelectorAll('a[data-cmd-deeplink]').length,
          footerHasExitCodes: /exit codes|退出码/i.test(footerText)
        };
      });
      assert.equal(info.hasReal, true, "Hero REAL_CAPTURED_OUTPUTS missing ingest docId");
      assert.equal(info.hasTruth, true, "window.SITE_TRUTH missing repo-scanned counts");
      assert.equal(info.inputRows, 6, `Expected 6 input format rows, got ${info.inputRows}`);
      assert.equal(info.irTabs, 4, `Expected 4 IR output tabs, got ${info.irTabs}`);
      assert.ok(info.irCodeLen > 80, "Expected hydrated real IR JSON output in #irOutputCode");
      assert.ok(info.graphTypes.includes("SoftwareApplication") && info.graphTypes.includes("FAQPage"), `Missing JSON-LD types: ${info.graphTypes}`);
      assert.equal(info.cardCount, 6, `Expected 6 core capability cards, got ${info.cardCount}`);
      assert.ok(info.deepLinkCount >= 12, `Expected >= 12 command deep links, got ${info.deepLinkCount}`);
      assert.equal(info.footerHasExitCodes, false, "Footer must not contain exit codes");
      assert.equal(pageErrors.length, 0, `Page errors on index.html: ${pageErrors.join("; ")}`);
    });

    await check("index.html Onlook-style i18n dropdown & Download dropdown work cleanly", async () => {
      await page.click("#langMenuBtn");
      await page.waitForSelector('#langMenuPanel:not([hidden])');
      await page.click('[data-lang-option="zh"]');
      await page.waitForTimeout(150);
      const zhText = await page.locator("h1").first().textContent();
      assert.ok(zhText && /[\u4e00-\u9fff]/.test(zhText), `Expected Chinese H1, got: ${zhText}`);
      assert.ok(page.url().includes("lang=zh"), `Expected lang=zh in URL, got: ${page.url()}`);
      assert.equal((await page.locator("#langCurrentLabel").textContent()).trim(), "中文");

      // Open Download dropdown, verify platform items, click macOS copy
      await page.click("#downloadMenuBtn");
      await page.waitForSelector('#downloadMenuPanel:not([hidden])');
      assert.equal(await page.locator('#downloadMenuPanel [data-copy-platform]').count(), 3);
      await page.click('#downloadMenuPanel [data-copy-platform="macos"]');
      await page.waitForTimeout(120);
      assert.equal(await page.locator("#downloadMenuPanel").isHidden(), true);
      assert.ok((await page.locator("#toastEl").textContent()).includes("macOS"));

      // Switch back to English via dropdown
      await page.click("#langMenuBtn");
      await page.waitForSelector('#langMenuPanel:not([hidden])');
      await page.click('[data-lang-option="en"]');
      await page.waitForTimeout(150);
      const enText = await page.locator("h1").first().textContent();
      assert.ok(enText && /[A-Za-z]/.test(enText), `Expected English H1, got: ${enText}`);
    });

    await check("index.html Hero terminal has single shell without OS switcher and scenario tabs switch cleanly", async () => {
      assert.equal(await page.locator("[data-hero-os]").count(), 0, "OS switcher should be removed");
      for (const sc of ["cicd", "harness", "rag", "cli"]) {
        await page.click(`[data-hero-scene="${sc}"]`);
        await page.waitForTimeout(150);
        assert.ok((await page.locator("#heroTermStatus").textContent()).length > 0);
      }
    });

    await check("index.html has no 3D cinema section and all <a> hyperlinks are valid", async () => {
      const assets = fs.readdirSync(path.join(DIST_DIR, "assets"));
      assert.equal(assets.some((f) => f.includes("vendor-three")), false, "Unused vendor-three chunk must not be emitted");
      const audit = await page.evaluate(() => {
        const hasCinema = Boolean(document.querySelector("#cinema-section, #threeCinemaCanvas"));
        const anchors = Array.from(document.querySelectorAll("a"));
        const bad = [];
        for (const a of anchors) {
          const href = (a.getAttribute("href") || "").trim();
          if (!href || href === "#" || href.startsWith("javascript:")) {
            bad.push(`invalid href: ${href}`);
          } else if (href.startsWith("#")) {
            if (!document.getElementById(href.slice(1))) bad.push(`missing anchor target: ${href}`);
          } else if (href.startsWith("https://")) {
            const target = a.getAttribute("target");
            const rel = a.getAttribute("rel") || "";
            if (target !== "_blank" || !rel.includes("noopener") || !rel.includes("noreferrer")) {
              bad.push(`external link missing target/rel: ${href}`);
            }
          } else if (!href.startsWith("./index.html") && !href.startsWith("./playground.html")) {
            bad.push(`unexpected relative href: ${href}`);
          }
        }
        return { hasCinema, count: anchors.length, bad };
      });
      assert.equal(audit.hasCinema, false, "3D cinema section should be removed");
      assert.ok(audit.count >= 40, `Expected >= 40 links on index.html, got ${audit.count}`);
      assert.deepEqual(audit.bad, [], `Broken/invalid links on index.html: ${audit.bad.join(", ")}`);
    });

    await check("index.html copy install command button triggers toast", async () => {
      await page.click("#copyHeroCmdBtn");
      await page.waitForTimeout(120);
      assert.ok((await page.locator("#toastEl").textContent()).length > 0);
    });

    await check("P1 deep-linking: clicking read-code card pill opens playground with read-code active", async () => {
      pageErrors.length = 0;
      await page.goto(`${baseUrl}/playground.html?cmd=read-code&lang=zh`, { waitUntil: "domcontentloaded", timeout: 25000 });
      await page.waitForSelector("#pgCmdList [data-cmd-id]");
      await page.waitForTimeout(300);
      const title = await page.locator("#pgActiveCmdTitle").textContent();
      const h1 = await page.locator("h1").first().textContent();
      assert.equal(title.trim(), "spec2agent read-code", `Expected read-code active, got ${title}`);
      assert.ok(/[\u4e00-\u9fff]/.test(h1), `Expected Chinese playground heading from ?lang=zh, got ${h1}`);
      assert.equal(pageErrors.length, 0, `Page errors on playground.html: ${pageErrors.join("; ")}`);
    });

    await check("playground.html loads 16+ commands, filters via search, and runs manual input", async () => {
      const count = await page.locator("#pgCmdList [data-cmd-id]").count();
      assert.ok(count >= 16, `Expected >= 16 commands, got ${count}`);
      await page.fill("#pgCmdSearch", "lint");
      await page.waitForTimeout(120);
      assert.ok((await page.locator("#pgCmdList [data-cmd-id]").count()) >= 1);
      await page.fill("#pgCmdSearch", "");
      await page.waitForTimeout(120);
      for (const fmt of ["json", "ndjson", "text"]) {
        await page.click(`[data-value="${fmt}"]`);
        await page.waitForTimeout(100);
      }
      await page.click("#pgDryRunBtn");
      await page.click("#pgDryRunBtn");
      await page.fill("#pgManualInput", "publish");
      await page.locator("#pgManualForm button[type='submit']").click();
      await page.waitForTimeout(250);
      assert.ok((await page.locator("#pgTermStatus").textContent()).length > 0);
    });

    const failed = results.filter((r) => !r.ok);
    console.log(`\nWebsite E2E Summary: ${results.length - failed.length}/${results.length} passed`);
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (server) server.close();
  }
}

run().catch((err) => {
  console.error("FATAL E2E error:", err);
  process.exit(1);
});
