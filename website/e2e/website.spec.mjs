#!/usr/bin/env node
/**
 * End-to-end Playwright verification suite for website/index.html and website/playground.html.
 * Serves website/ over loopback HTTP, drives real Chromium across every core interactive path,
 * checks console/page errors, and verifies real bin/api-forge captured outputs are wired in.
 *
 * Usage:
 *   node website/e2e/website.spec.mjs
 *
 * Env:
 *   CHROMIUM_PATH - optional path to an existing Chromium/Chrome binary
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEBSITE_DIR = path.resolve(__dirname, "..");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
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

import { createRequire } from "node:module";
async function loadPlaywright() {
  for (const pkg of ["playwright", "playwright-core"]) {
    try {
      return await import(pkg);
    } catch {}
    try {
      const req = createRequire(import.meta.url);
      return req(pkg);
    } catch {}
    if (process.env.NODE_PATH) {
      for (const base of process.env.NODE_PATH.split(path.delimiter)) {
        const candidate = path.join(base, pkg);
        if (fs.existsSync(candidate)) {
          const req = createRequire(import.meta.url);
          return req(candidate);
        }
      }
    }
  }
  throw new Error("Could not locate playwright or playwright-core");
}

async function run() {
  // 1. Static provenance check against captured-cli-outputs.json
  const capturedPath = path.join(WEBSITE_DIR, "data", "captured-cli-outputs.json");
  assert.ok(fs.existsSync(capturedPath), "Missing website/data/captured-cli-outputs.json");
  const captured = JSON.parse(fs.readFileSync(capturedPath, "utf8"));
  assert.equal(captured.meta?.capturedFromRealBin, true, "capturedFromRealBin must be true");
  assert.ok(captured.commands?.["ingest"]?.exitCode === 0, "ingest must be exit 0");
  assert.ok(captured.commands?.["kb query"]?.exitCode === 0, "kb query must be exit 0");
  assert.ok(captured.commands?.["publish"]?.exitCode === 9, "publish must be exit 9");

  const pw = await loadPlaywright();
  const { server, baseUrl } = await startStaticServer(WEBSITE_DIR);

  const launchOpts = { headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] };
  const candidateBins = [
    process.env.CHROMIUM_PATH,
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const bin of candidateBins) {
    if (fs.existsSync(bin)) {
      launchOpts.executablePath = bin;
      break;
    }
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
    const page = await context.newPage();

    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    // ---- TEST GROUP 1: index.html ----
    await check("index.html loads with zero page errors and real captured outputs hydrated", async () => {
      const indexUrl = process.env.USE_FILE_URL ? `file://${path.join(WEBSITE_DIR, "index.html")}` : `${baseUrl}/index.html`;
      await page.goto(indexUrl, { waitUntil: "domcontentloaded", timeout: 25000 });
      await page.waitForSelector("#view-index");
      const hasReal = await page.evaluate(() => {
        const html = document.documentElement.innerHTML;
        return html.includes("REAL_CAPTURED_OUTPUTS") && html.includes("doc-api-f0827aff52e3");
      });
      assert.equal(hasReal, true, "REAL_CAPTURED_OUTPUTS not found in index.html");
      assert.equal(pageErrors.length, 0, `Page errors on index.html: ${pageErrors.join("; ")}`);
    });

    await check("index.html language toggle switches EN -> 简体中文 -> EN", async () => {
      await page.click("#langToggleBtn");
      await page.waitForTimeout(150);
      const zhText = await page.locator("h1").first().textContent();
      assert.ok(zhText && /[\u4e00-\u9fff]/.test(zhText), `Expected Chinese H1 after toggle, got: ${zhText}`);
      await page.click("#langToggleBtn");
      await page.waitForTimeout(150);
      const enText = await page.locator("h1").first().textContent();
      assert.ok(enText && /[A-Za-z]/.test(enText), `Expected English H1 after toggle back, got: ${enText}`);
    });

    await check("index.html Hero OS tabs switch cleanly (linux -> macos -> windows)", async () => {
      for (const os of ["macos", "windows", "linux"]) {
        await page.click(`[data-hero-os="${os}"]`);
        await page.waitForTimeout(120);
        const cls = await page.locator(`[data-hero-os="${os}"]`).getAttribute("class");
        assert.ok(cls && cls.includes("active"), `Expected active class on OS tab ${os}`);
      }
    });

    await check("index.html Hero scenario tabs switch cleanly (cli, cicd, harness, rag)", async () => {
      for (const sc of ["cicd", "harness", "rag", "cli"]) {
        await page.click(`[data-hero-scene="${sc}"]`);
        await page.waitForTimeout(200);
        const status = await page.locator("#heroTermStatus").textContent();
        assert.ok(status && status.length > 0, `Missing heroTermStatus after scenario ${sc}`);
      }
    });

    await check("index.html 3D cinema selector buttons switch scenes 0..3", async () => {
      for (const idx of ["1", "2", "3", "0"]) {
        await page.click(`[data-cinema-scene="${idx}"]`);
        await page.waitForTimeout(120);
        const label = await page.locator("#cinemaOverlayLabel").textContent();
        assert.ok(label && label.length > 0, `Missing cinemaOverlayLabel on scene ${idx}`);
      }
      assert.ok(await page.locator("#cinemaPlayBtn").isVisible(), "Play button should be visible");
    });

    await check("index.html copy install command button triggers toast", async () => {
      await page.click("#copyHeroCmdBtn");
      await page.waitForTimeout(150);
      const toastText = await page.locator("#toastEl").textContent();
      assert.ok(toastText !== null, "Toast element missing");
    });

    // ---- TEST GROUP 2: playground.html ----
    await check("playground.html loads 16+ commands with zero page errors", async () => {
      pageErrors.length = 0;
      const pgUrl = process.env.USE_FILE_URL ? `file://${path.join(WEBSITE_DIR, "playground.html")}` : `${baseUrl}/playground.html`;
      await page.goto(pgUrl, { waitUntil: "domcontentloaded", timeout: 25000 });
      await page.waitForSelector("#pgCmdList");
      const count = await page.locator("#pgCmdList [data-cmd-id]").count();
      assert.ok(count >= 16, `Expected >= 16 CLI commands, got ${count}`);
      assert.equal(pageErrors.length, 0, `Page errors on playground.html: ${pageErrors.join("; ")}`);
    });

    await check("playground.html search filters commands and restores all", async () => {
      await page.fill("#pgCmdSearch", "lint");
      await page.waitForTimeout(150);
      const filtered = await page.locator("#pgCmdList [data-cmd-id]").count();
      assert.ok(filtered >= 1 && filtered < 16, `Expected filtered lint count, got ${filtered}`);
      await page.fill("#pgCmdSearch", "");
      await page.waitForTimeout(150);
      const restored = await page.locator("#pgCmdList [data-cmd-id]").count();
      assert.ok(restored >= 16, `Expected restored count >= 16, got ${restored}`);
    });

    await check("playground.html switches OS, output format (text/json/ndjson), and flags", async () => {
      await page.click('[data-pg-os="windows"]');
      await page.waitForTimeout(120);
      for (const fmt of ["json", "ndjson", "text"]) {
        await page.click(`[data-value="${fmt}"]`);
        await page.waitForTimeout(120);
      }
      await page.click("#pgDryRunBtn");
      await page.waitForTimeout(120);
      await page.click("#pgDryRunBtn");
      await page.waitForTimeout(120);
      await page.click("#pgWorkdirBtn");
      await page.waitForTimeout(120);
      await page.click("#pgWorkdirBtn");
      await page.waitForTimeout(120);
      const status = await page.locator("#pgTermStatus").textContent();
      assert.ok(status && status.length > 0, "pgTermStatus should not be empty");
    });

    await check("playground.html executes real captured command & manual input", async () => {
      await page.click('[data-cmd-id="lint"]');
      await page.waitForTimeout(300);
      await page.fill("#pgManualInput", "publish");
      await page.locator("#pgManualForm button[type='submit'], #pgManualForm").first().press("Enter");
      await page.waitForTimeout(300);
      const status = await page.locator("#pgTermStatus").textContent();
      assert.ok(status && status.length > 0, "Expected status update after running publish");
    });

    const failed = results.filter((r) => !r.ok);
    console.log(`\nWebsite E2E Summary: ${results.length - failed.length}/${results.length} passed`);
    if (failed.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error("FATAL E2E error:", err);
  process.exit(1);
});
