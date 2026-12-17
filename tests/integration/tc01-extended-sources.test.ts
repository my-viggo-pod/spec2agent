import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCapture } from "../helpers-cli.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const FIXTURES =
  process.env.MARKITDOWN_FIXTURES ??
  "/root/codespace/source-code/document-parsing/markitdown/packages/markitdown/tests/test_files";
const VENV_PY = path.join(REPO_ROOT, ".tools/venv-markitdown/bin/python");
const haveFixtures = fsSync.existsSync(FIXTURES);
const haveVenv = fsSync.existsSync(VENV_PY);
const tempDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all([
    ...tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
    ...servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))),
  ]);
});

async function tmpWith(files: string[]): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-tc01x-"));
  tempDirs.push(d);
  for (const f of files) await fs.copyFile(path.join(FIXTURES, f), path.join(d, f));
  return d;
}

describe.skipIf(!haveFixtures)("TC-01 extended formats 8-15 (offline)", () => {
  it.skipIf(!haveVenv)("html / ipynb / msg via isolated MarkItDown worker", async () => {
    const d = await tmpWith(["test_blog.html", "test_notebook.ipynb", "test_outlook_msg.msg"]);
    const html = await runCapture(["parse", "--workdir", d, "--input", "test_blog.html", "--emit", "markdown", "--json"]);
    expect(html.code).toBe(0);
    expect(html.stderr).toBe("");
    expect(html.json.data.format).toBe("html");
    expect(html.json.data.engineId).toBe("markitdown");
    expect(html.json.data.markdown.length).toBeGreaterThan(50);
    const prov = html.json.data.document.provenance;
    expect(prov.snapshotPath).toMatch(/\.api-forge\/snapshots\/.+\.html$/);
    expect(fsSync.existsSync(prov.snapshotPath)).toBe(true);
    expect(prov.sourceUri).toMatch(/^file:\/\//);

    const nb = await runCapture(["parse", "--workdir", d, "--input", "test_notebook.ipynb", "--json"]);
    expect(nb.code).toBe(0);
    expect(nb.json.data.document.sourceFormat).toBe("ipynb");

    const msg = await runCapture(["parse", "--workdir", d, "--input", "test_outlook_msg.msg", "--json"]);
    expect(msg.code).toBe(0);
    expect(msg.json.data.document.sourceFormat).toBe("msg");
  });

  it("image / audio / xml parse natively offline", async () => {
    const d = await tmpWith(["test.jpg", "test.wav", "test.mp3", "test_rss.xml"]);
    const jpg = await runCapture(["parse", "--workdir", d, "--input", "test.jpg", "--json"]);
    expect(jpg.code).toBe(0);
    expect(jpg.json.data.document.sourceFormat).toBe("image");
    expect(jpg.json.data.markdown).toMatch(/Width: \d+/);
    const wav = await runCapture(["parse", "--workdir", d, "--input", "test.wav", "--json"]);
    expect(wav.json.data.document.sourceFormat).toBe("audio");
    expect(wav.json.data.markdown).toMatch(/Duration: [\d.]+s/);
    const mp3 = await runCapture(["parse", "--workdir", d, "--input", "test.mp3", "--json"]);
    expect(mp3.code).toBe(0);
    expect(mp3.json.data.markdown).toContain("Transcription: skipped");
    const xml = await runCapture(["parse", "--workdir", d, "--input", "test_rss.xml", "--json"]);
    expect(xml.json.data.document.sourceFormat).toBe("xml");
    expect(xml.json.data.markdown).toContain("```xml");
  });

  it("zip entries flow back through the parser; traversal is rejected", async () => {
    const d = await mkZipDir();
    const ok = await runCapture(["parse", "--workdir", d, "--input", "ok.zip", "--emit", "markdown", "--json"]);
    expect(ok.code).toBe(0);
    expect(ok.json.data.markdown).toContain("## a.md");
    expect(ok.json.data.markdown).toContain("zipped-heading");
    expect(ok.json.data.markdown).toContain("## sub/b.csv");
    const evil = await runCapture(["parse", "--workdir", d, "--input", "evil.zip", "--json"]);
    expect(evil.code).toBe(8);
    expect(evil.json.error.code).toBe("PERMISSION_DENIED");
    expect(fsSync.existsSync(path.join(path.dirname(d), "evil.md"))).toBe(false);
  });

  it.skipIf(!haveVenv)("remote page fetch keeps snapshot and sourceUri; --enhance without key is a no-op", async () => {
    const d = await tmpWith([]);
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><body><h1>Remote Doc</h1><p>hello snapshot</p></body></html>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/doc.html`;
    const r = await runCapture(["parse", "--workdir", d, "--url", url, "--enhance", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.data.document.sourceFormat).toBe("webpage");
    expect(r.json.data.document.provenance.sourceUri).toBe(url);
    expect(fsSync.existsSync(r.json.data.document.provenance.snapshotPath)).toBe(true);
    expect(r.json.data.markdown).not.toContain("AI Summary");
    expect(r.json.data.enhanced).toBeUndefined();

    // snapshot -> ingest -> kb query citation.snapshotUrl
    const irPath = path.join(d, "page.ir.json");
    await fs.writeFile(irPath, JSON.stringify(r.json.data.document), "utf8");
    expect((await runCapture(["ingest", "--workdir", d, "--source", irPath, "--domain", "design", "--json"])).code).toBe(0);
    const q = await runCapture(["kb", "query", "--workdir", d, "--q", "hello snapshot", "--domain", "design", "--json"]);
    expect(q.code).toBe(0);
    expect(q.json.data.citations[0].snapshotUrl).toMatch(/^file:\/\/.*\.html$/);
  });

  it("missing MarkItDown runtime gives actionable PARSE_FAILED", async () => {
    const d = await tmpWith(["test_blog.html"]);
    process.env.APIFORGE_MARKITDOWN_PYTHON = "python3";
    try {
      const r = await runCapture(["parse", "--workdir", d, "--input", "test_blog.html", "--json"]);
      if (!python3HasMarkitdown()) {
        expect(r.code).toBe(3);
        expect(r.json.error.code).toBe("PARSE_FAILED");
        expect(r.json.error.hint).toContain("setup-markitdown-venv.sh");
      }
    } finally {
      delete process.env.APIFORGE_MARKITDOWN_PYTHON;
    }
  });

  it("rejects --input together with --url and non-http urls", async () => {
    const d = await tmpWith([]);
    expect((await runCapture(["parse", "--workdir", d, "--input", "a.md", "--url", "http://x", "--json"])).code).toBe(2);
    expect((await runCapture(["parse", "--workdir", d, "--url", "file:///etc/passwd", "--json"])).code).toBe(2);
  });
});

function python3HasMarkitdown(): boolean {
  try {
    const { spawnSync } = require("node:child_process") as typeof import("node:child_process");
    return spawnSync("python3", ["-c", "import markitdown"]).status === 0;
  } catch {
    return false;
  }
}

async function mkZipDir(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-zip-"));
  tempDirs.push(d);
  const { spawnSync } = await import("node:child_process");
  const script = `
import zipfile
with zipfile.ZipFile("ok.zip","w") as z:
    z.writestr("a.md","# zipped-heading\\n\\nbody")
    z.writestr("sub/b.csv","h1,h2\\n1,2\\n")
    z.writestr("skip.bin","\\x00\\x01")
with zipfile.ZipFile("evil.zip","w") as z:
    z.writestr("../evil.md","# evil")
`;
  const r = spawnSync("python3", ["-c", script], { cwd: d });
  expect(r.status).toBe(0);
  return d;
}
