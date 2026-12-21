#!/usr/bin/env node
// Cross-platform worker build and Python venv setup runner.
// Usage: node scripts/setup-workers.mjs <build-code|build-doc|build-weknora|setup-markitdown|setup-paddleocr>
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IS_WIN = process.platform === "win32";
const EXE = IS_WIN ? ".exe" : "";
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const OUT_BIN_DIR = path.join(REPO_ROOT, ".tools", "bin");

function hasCommand(cmd) {
  const probe = IS_WIN
    ? spawnSync("where", [cmd], { stdio: "ignore", shell: false })
    : spawnSync("command", ["-v", cmd], { stdio: "ignore", shell: true });
  return probe.status === 0;
}

function run(cmd, args, { cwd = REPO_ROOT, env = process.env } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    stdio: "inherit",
    shell: false,
  });
  if (res.error) {
    throw new Error(`Failed to run ${cmd}: ${res.error.message}`);
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function chmodExec(filePath) {
  if (!IS_WIN) {
    fs.chmodSync(filePath, 0o755);
  }
}

function venvBin(venvDir, name) {
  return IS_WIN
    ? path.join(venvDir, "Scripts", `${name}.exe`)
    : path.join(venvDir, "bin", name);
}

function findPython() {
  for (const candidate of IS_WIN ? ["python", "python3"] : ["python3", "python"]) {
    if (hasCommand(candidate)) return candidate;
  }
  throw new Error("Python 3 interpreter not found on PATH.");
}

function buildCode() {
  const outBin = path.join(OUT_BIN_DIR, `go-ast-extractor${EXE}`);
  const srcGo = path.join(REPO_ROOT, "src", "ingestion", "code-intel", "workers", "go_ast_extractor.go");
  fs.mkdirSync(OUT_BIN_DIR, { recursive: true });
  run("go", ["build", "-o", outBin, srcGo]);
  chmodExec(outBin);
  console.log(`Built Go AST extractor at ${outBin}`);
}

function buildDoc() {
  const pdfInspectorDir = process.env.PDF_INSPECTOR_DIR || path.resolve(REPO_ROOT, "..", "pdf-inspector");
  const manifestPath = path.join(pdfInspectorDir, "Cargo.toml");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`pdf-inspector source not found at ${pdfInspectorDir}`);
  }
  const targetDir = path.join(REPO_ROOT, ".tools", "pdf-inspector-target");
  fs.mkdirSync(targetDir, { recursive: true });
  fs.mkdirSync(OUT_BIN_DIR, { recursive: true });

  run("cargo", [
    "build",
    "--manifest-path", manifestPath,
    "--release",
    "--bin", "detect-pdf",
    "--bin", "pdf2md",
    "--target-dir", targetDir,
  ]);

  for (const name of ["detect-pdf", "pdf2md"]) {
    const src = path.join(targetDir, "release", `${name}${EXE}`);
    const dst = path.join(OUT_BIN_DIR, `${name}${EXE}`);
    fs.copyFileSync(src, dst);
    chmodExec(dst);
  }
  console.log(`Built detect-pdf and pdf2md in ${OUT_BIN_DIR}`);
}

function buildWeknora() {
  const weknoraDir = process.env.WEKNORA_DIR || path.resolve(REPO_ROOT, "..", "WeKnora");
  if (!fs.existsSync(path.join(weknoraDir, "go.mod"))) {
    throw new Error(`WeKnora source not found at ${weknoraDir}`);
  }
  const outBin = path.join(OUT_BIN_DIR, `WeKnora-lite${EXE}`);
  fs.mkdirSync(OUT_BIN_DIR, { recursive: true });

  const ldflags =
    "-w -s -X github.com/Tencent/WeKnora/internal/handler.Edition=lite -X google.golang.org/protobuf/reflect/protoregistry.conflictPolicy=warn";

  run(
    "go",
    ["build", "-tags", "sqlite_fts5", "-ldflags", ldflags, "-o", outBin, "./cmd/server"],
    {
      cwd: weknoraDir,
      env: {
        ...process.env,
        GOTOOLCHAIN: process.env.GOTOOLCHAIN || "auto",
        CGO_ENABLED: "1",
        CGO_CFLAGS: "-Wno-deprecated-declarations",
        EDITION: "lite",
      },
    },
  );
  chmodExec(outBin);
  console.log(`Built WeKnora-lite at ${outBin}`);
}

function setupMarkitdown() {
  const venvDir = path.join(REPO_ROOT, ".tools", "venv-markitdown");
  const src = process.env.MARKITDOWN_SRC || "";
  const spec = src && fs.existsSync(src) && fs.statSync(src).isDirectory()
    ? `${src}[outlook]`
    : "markitdown[outlook]";
  const indexArgs = process.env.PIP_INDEX_URL ? ["--index-url", process.env.PIP_INDEX_URL] : [];

  if (hasCommand("uv")) {
    run("uv", ["venv", venvDir, "--python", "3.12"]);
    run("uv", ["pip", "install", "--python", venvBin(venvDir, "python"), ...indexArgs, spec]);
  } else {
    const py = findPython();
    run(py, ["-m", "venv", venvDir]);
    run(venvBin(venvDir, "pip"), ["install", ...indexArgs, spec]);
  }
  console.log(`MarkItDown venv ready at ${venvDir}`);
}

function setupPaddleocr() {
  const venvDir = path.join(REPO_ROOT, ".tools", "paddleocr-venv");
  const pkgs = ["paddleocr", "pypdfium2", "pillow"];

  if (hasCommand("uv")) {
    run("uv", ["venv", venvDir, "--python", "3.12"]);
    run("uv", ["pip", "install", "--python", venvBin(venvDir, "python"), ...pkgs]);
  } else {
    const py = findPython();
    run(py, ["-m", "venv", venvDir]);
    run(venvBin(venvDir, "pip"), ["install", "--upgrade", "pip"]);
    run(venvBin(venvDir, "pip"), ["install", ...pkgs]);
  }
  console.log(`PaddleOCR venv ready at ${venvDir}`);
}

const TASKS = {
  "build-code": buildCode,
  "build-doc": buildDoc,
  "build-weknora": buildWeknora,
  "setup-markitdown": setupMarkitdown,
  "setup-paddleocr": setupPaddleocr,
};

const task = process.argv[2];
const handler = task ? TASKS[task] : undefined;
if (!handler) {
  console.error(`Usage: node scripts/setup-workers.mjs <${Object.keys(TASKS).join("|")}>`);
  process.exit(1);
}

handler();
