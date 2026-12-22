import { resolvePythonBin } from "../../src/runtime/platform.js";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCapture } from "../helpers-cli.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const EXTERNAL_FIXTURES =
  process.env.MARKITDOWN_FIXTURES ??
  "/root/codespace/source-code/document-parsing/markitdown/packages/markitdown/tests/test_files";
const VENV_PY = path.join(REPO_ROOT, ".tools/venv-markitdown/bin/python");
const haveExternalMsgFixture = fsSync.existsSync(path.join(EXTERNAL_FIXTURES, "test_outlook_msg.msg"));
const haveVenv = fsSync.existsSync(VENV_PY);
const tempDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all([
    ...tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
    ...servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))),
  ]);
});

async function mkTempDir(prefix = "spec2agent-tc01x-"): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

/** 生成最小合法 PNG 头（2x3 像素）用于离线元数据解析 */
function makeMinimalPng(): Buffer {
  const buf = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(320, 16);
  buf.writeUInt32BE(240, 20);
  return buf;
}

/** 生成最小合法 44 字节 PCM WAV 头（1s @ 8000Hz 单声道 8-bit） */
function makeMinimalWav(): Buffer {
  const buf = Buffer.alloc(52);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(44, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22); // channels
  buf.writeUInt32LE(8000, 24); // sampleRate
  buf.writeUInt32LE(8000, 28); // byteRate
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(8000, 40);
  return buf;
}

function python3HasMarkitdown(): boolean {
  try {
    return spawnSync(resolvePythonBin().command, [...resolvePythonBin().args, "-c", "import markitdown"]).status === 0;
  } catch {
    return false;
  }
}

describe("TC-01 extended formats 8-15 (self-contained offline)", () => {
  it.skipIf(!haveVenv)("html / ipynb via isolated MarkItDown worker (synthetic self-contained fixtures)", async () => {
    const d = await mkTempDir();
    await fs.writeFile(
      path.join(d, "blog.html"),
      "<!doctype html><html><head><title>API Blog</title></head><body><h1>Payments API</h1><p>GET /v1/payments returns paginated payment items for merchant accounts.</p></body></html>",
      "utf8",
    );
    await fs.writeFile(
      path.join(d, "demo.ipynb"),
      JSON.stringify({
        cells: [
          { cell_type: "markdown", metadata: {}, source: ["# Notebook Spec\n", "GET /v1/items"] },
          { cell_type: "code", execution_count: 1, metadata: {}, outputs: [], source: ["print('hello')"] },
        ],
        metadata: {},
        nbformat: 4,
        nbformat_minor: 5,
      }),
      "utf8",
    );

    const html = await runCapture(["parse", "--workdir", d, "--input", "blog.html", "--emit", "markdown", "--json"]);
    expect(html.code).toBe(0);
    expect(html.stderr).toBe("");
    expect(html.json.data.format).toBe("html");
    expect(html.json.data.engineId).toBe("markitdown");
    expect(html.json.data.markdown).toContain("Payments API");
    const prov = html.json.data.document.provenance;
    expect(prov.snapshotPath).toMatch(/\.spec2agent[\\/]snapshots[\\/].+\.html$/);
    expect(fsSync.existsSync(prov.snapshotPath)).toBe(true);
    expect(prov.sourceUri).toMatch(/^file:\/\//);

    const nb = await runCapture(["parse", "--workdir", d, "--input", "demo.ipynb", "--json"]);
    expect(nb.code).toBe(0);
    expect(nb.json.data.document.sourceFormat).toBe("ipynb");
  });

  it.skipIf(!haveVenv || !haveExternalMsgFixture)("outlook .msg via isolated MarkItDown worker", async () => {
    const d = await mkTempDir();
    await fs.copyFile(path.join(EXTERNAL_FIXTURES, "test_outlook_msg.msg"), path.join(d, "test_outlook_msg.msg"));
    const msg = await runCapture(["parse", "--workdir", d, "--input", "test_outlook_msg.msg", "--json"]);
    expect(msg.code).toBe(0);
    expect(msg.json.data.document.sourceFormat).toBe("msg");
  });

  it("image / audio / xml parse natively offline, include SHA-256 in media Markdown, and emit valid OpenAPI JSON", async () => {
    const d = await mkTempDir();
    await fs.writeFile(path.join(d, "sample.png"), makeMinimalPng());
    await fs.writeFile(path.join(d, "sample.wav"), makeMinimalWav());
    await fs.writeFile(path.join(d, "truncated.wav"), Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(36), Buffer.from("fmt "), Buffer.alloc(4)]));
    await fs.writeFile(path.join(d, "sample.mp3"), Buffer.from("ID3dummy-audio-bytes"));
    await fs.writeFile(
      path.join(d, "feed.xml"),
      `<?xml version="1.0"?><api><endpoint>GET /v1/orders</endpoint></api>`,
      "utf8",
    );

    const png = await runCapture(["parse", "--workdir", d, "--input", "sample.png", "--json"]);
    expect(png.code).toBe(0);
    expect(png.json.data.document.sourceFormat).toBe("image");
    expect(png.json.data.markdown).toContain("Width: 320");
    expect(png.json.data.markdown).toContain("Height: 240");
    expect(png.json.data.markdown).toMatch(/SHA-256:\s+sha256:[0-9a-f]{64}/);

    const wav = await runCapture(["parse", "--workdir", d, "--input", "sample.wav", "--json"]);
    expect(wav.code).toBe(0);
    expect(wav.json.data.document.sourceFormat).toBe("audio");
    expect(wav.json.data.markdown).toContain("Duration: 1s");
    expect(wav.json.data.markdown).toMatch(/SHA-256:\s+sha256:[0-9a-f]{64}/);

    // 截断 WAV 不应触发 RangeError 崩溃
    const truncWav = await runCapture(["parse", "--workdir", d, "--input", "truncated.wav", "--json"]);
    expect(truncWav.code).toBe(0);

    const mp3 = await runCapture(["parse", "--workdir", d, "--input", "sample.mp3", "--json"]);
    expect(mp3.code).toBe(0);
    expect(mp3.json.data.markdown).toContain("Transcription: skipped");

    const outDir = path.join(d, "openapi-out");
    const xml = await runCapture(["parse", "--workdir", d, "--input", "feed.xml", "--emit", "openapi", "--output", outDir, "--json"]);
    expect(xml.code).toBe(0);
    expect(xml.json.data.document.sourceFormat).toBe("xml");
    const writtenOpenApi = await fs.readFile(path.join(outDir, "feed.openapi.json"), "utf8");
    expect(writtenOpenApi.trim()).not.toBe("undefined");
    expect(JSON.parse(writtenOpenApi).openapi).toBe("3.0.3");
  });

  it("zip entries flow back through the parser; enforces depth<=3, rejects traversal/symlink/too-many-entries/corrupt zip", async () => {
    const d = await mkTempDir("spec2agent-zip-");
    const script = `
import io, zipfile

# 1. 合法 ZIP
with zipfile.ZipFile("ok.zip","w") as z:
    z.writestr("a.md","# zipped-heading\\n\\nbody")
    z.writestr("sub/b.csv","h1,h2\\n1,2\\n")
    z.writestr("skip.bin","\\x00\\x01")

# 2. 路径穿越 ZIP
with zipfile.ZipFile("evil.zip","w") as z:
    z.writestr("../evil.md","# evil")

# 3. 绝对路径与反斜杠穿越 ZIP
with zipfile.ZipFile("abs.zip","w") as z:
    z.writestr("/etc/passwd","root")
with zipfile.ZipFile("bs.zip","w") as z:
    z.writestr("..\\\\evil.md","# evil")

# 4. 符号链接条目 ZIP
with zipfile.ZipFile("symlink.zip","w") as z:
    zi = zipfile.ZipInfo("link.md")
    zi.create_system = 3
    zi.external_attr = (0o120777 << 16)
    z.writestr(zi, "/etc/passwd")

# 5. 4 层嵌套 ZIP（超过 MAX_ZIP_DEPTH = 3）
def zip_bytes(name, content):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(name, content)
    return buf.getvalue()

l4 = zip_bytes("leaf.md", "# leaf")
l3 = zip_bytes("l4.zip", l4)
l2 = zip_bytes("l3.zip", l3)
with open("deep4.zip", "wb") as f:
    f.write(zip_bytes("l2.zip", l2))

# 6. 超过 200 条目 ZIP
with zipfile.ZipFile("many.zip","w") as z:
    for i in range(201):
        z.writestr(f"f{i}.md", f"# {i}")

# 7. 损坏 ZIP
with open("corrupt.zip", "wb") as f:
    f.write(b"not-a-valid-zip-header")
`;
    const prep = spawnSync(resolvePythonBin().command, [...resolvePythonBin().args, "-c", script], { cwd: d });
    expect(prep.status).toBe(0);

    const ok = await runCapture(["parse", "--workdir", d, "--input", "ok.zip", "--emit", "markdown", "--json"]);
    expect(ok.code).toBe(0);
    expect(ok.json.data.markdown).toContain("## a.md");
    expect(ok.json.data.markdown).toContain("zipped-heading");
    expect(ok.json.data.markdown).toContain("## sub/b.csv");

    for (const unsafeZip of ["evil.zip", "abs.zip", "bs.zip", "symlink.zip"]) {
      const r = await runCapture(["parse", "--workdir", d, "--input", unsafeZip, "--json"]);
      expect(r.code).toBe(8);
      expect(r.json.error.code).toBe("PERMISSION_DENIED");
    }
    expect(fsSync.existsSync(path.join(path.dirname(d), "evil.md"))).toBe(false);

    // 4 层嵌套 ZIP 必须被 MAX_ZIP_DEPTH=3 拦截（验证深度闭包修复）
    const deep = await runCapture(["parse", "--workdir", d, "--input", "deep4.zip", "--json"]);
    expect(deep.code).toBe(2);
    expect(deep.json.error.code).toBe("INVALID_INPUT");
    expect(deep.json.error.message).toContain("depth limit");

    const many = await runCapture(["parse", "--workdir", d, "--input", "many.zip", "--json"]);
    expect(many.code).toBe(2);
    expect(many.json.error.code).toBe("INVALID_INPUT");

    const corrupt = await runCapture(["parse", "--workdir", d, "--input", "corrupt.zip", "--json"]);
    expect(corrupt.code).toBe(2);
    expect(corrupt.json.error.code).toBe("INVALID_INPUT");
  });

  it("blocks SSRF targets (loopback by default, metadata, IPv4-mapped IPv6, RFC1918, redirect-to-metadata)", async () => {
    const d = await mkTempDir();
    const server = http.createServer((req, res) => {
      if (req.url === "/redir-meta") {
        res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      if (req.url === "/502") {
        res.writeHead(502);
        res.end("bad gateway");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><body>ok</body></html>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    const port = (server.address() as { port: number }).port;

    // 默认禁止环回、元数据、私网与 IPv4-mapped IPv6
    for (const blockedUrl of [
      `http://127.0.0.1:${port}/doc.html`,
      "http://169.254.169.254/latest/meta-data/",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://10.0.0.1/internal",
    ]) {
      const res = await runCapture(["parse", "--workdir", d, "--url", blockedUrl, "--json"]);
      expect(res.code).toBe(8);
      expect(res.json.error.code).toBe("PERMISSION_DENIED");
    }

    // 即使显式放行本地环回，重定向到云元数据依然必须被逐跳拦截
    process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH = "1";
    try {
      const redir = await runCapture(["parse", "--workdir", d, "--url", `http://127.0.0.1:${port}/redir-meta`, "--json"]);
      expect(redir.code).toBe(8);
      expect(redir.json.error.code).toBe("PERMISSION_DENIED");

      const err502 = await runCapture(["parse", "--workdir", d, "--url", `http://127.0.0.1:${port}/502`, "--json"]);
      expect(err502.code).toBe(3);
      expect(err502.json.error.code).toBe("PARSE_FAILED");
    } finally {
      delete process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH;
    }
  });

  it.skipIf(!haveVenv)("remote page fetch keeps snapshot and sourceUri when loopback opted-in; --enhance without key is a no-op", async () => {
    const d = await mkTempDir();
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><body><h1>Remote Doc</h1><p>hello snapshot</p></body></html>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/doc.html`;

    process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH = "1";
    try {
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
    } finally {
      delete process.env.SPEC2AGENT_ALLOW_LOOPBACK_FETCH;
    }
  });

  it("missing MarkItDown runtime gives actionable PARSE_FAILED", async () => {
    const d = await mkTempDir();
    await fs.writeFile(path.join(d, "page.html"), "<html><body><h1>Hi</h1></body></html>", "utf8");
    process.env.SPEC2AGENT_MARKITDOWN_PYTHON = resolvePythonBin().command;
    try {
      const r = await runCapture(["parse", "--workdir", d, "--input", "page.html", "--json"]);
      if (!python3HasMarkitdown()) {
        expect(r.code).toBe(3);
        expect(r.json.error.code).toBe("PARSE_FAILED");
        expect(r.json.error.hint).toContain("setup-markitdown-venv");
      }
    } finally {
      delete process.env.SPEC2AGENT_MARKITDOWN_PYTHON;
    }
  });

  it("rejects --input together with --url and non-http urls", async () => {
    const d = await mkTempDir();
    expect((await runCapture(["parse", "--workdir", d, "--input", "a.md", "--url", "http://example.com", "--json"])).code).toBe(2);
    expect((await runCapture(["parse", "--workdir", d, "--url", "file:///etc/passwd", "--json"])).code).toBe(2);
  });
});
