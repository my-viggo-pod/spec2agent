#!/usr/bin/env node
// Cross-platform offline verification for `npm pack` tarball integrity
// and unpacked `bin/spec2agent` end-to-end CLI smoke suite.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IS_WIN = process.platform === "win32";
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

const REQUIRED_TAR_ENTRIES = [
  "package/bin/spec2agent",
  "package/dist/cli/main.js",
  "package/dist/index.js",
  "package/scripts/verify-release-pack.mjs",
  "package/scripts/setup-workers.mjs",
  "package/src/ingestion/code-intel/workers/python_ast_worker.py",
  "package/src/ingestion/doc-parser/workers/zip_worker.py",
  "package/README.md",
];

function runNpm(args, cwd) {
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath && fs.existsSync(npmExecPath)) {
    return spawnSync(process.execPath, [npmExecPath, ...args], {
      cwd,
      encoding: "utf8",
      shell: false,
    });
  }
  return spawnSync(IS_WIN ? "npm.cmd" : "npm", args, {
    cwd,
    encoding: "utf8",
    shell: IS_WIN,
  });
}

function runCommand(cmd, args, cwd) {
  return spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    shell: false,
  });
}

function assertOk(res, label) {
  if (res.error) {
    throw new Error(`${label} failed to spawn: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(
      `${label} exited with code ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
    );
  }
}

function runCliJson(binPath, args, cwd, label, validate) {
  const res = runCommand(process.execPath, [binPath, ...args], cwd);
  assertOk(res, label);
  let parsed;
  try {
    parsed = JSON.parse(res.stdout);
  } catch (err) {
    throw new Error(`${label} did not emit valid JSON: ${err.message}\nSTDOUT:\n${res.stdout}`);
  }
  if (!validate(parsed)) {
    throw new Error(`${label} assertion failed.\nJSON:\n${JSON.stringify(parsed, null, 2)}`);
  }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-release-smoke-"));

try {
  console.log("[1/4] Packing tarball into temporary directory...");
  const packRes = runNpm(["pack", "--silent", "--pack-destination", tmpDir], REPO_ROOT);
  assertOk(packRes, "npm pack");
  const lines = packRes.stdout.trim().split(/\r?\n/).filter(Boolean);
  const tgzName = lines.at(-1);
  if (!tgzName) {
    throw new Error("npm pack did not print a tarball filename.");
  }
  const tgzPath = path.join(tmpDir, tgzName);
  if (!fs.existsSync(tgzPath)) {
    throw new Error(`Expected tarball not found at ${tgzPath}`);
  }

  console.log("[2/4] Verifying tarball contents...");
  const listRes = runCommand("tar", ["-tzf", tgzPath], tmpDir);
  assertOk(listRes, "tar -tzf");
  const entries = new Set(
    listRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/^\.\//, ""))
      .filter(Boolean),
  );

  for (const required of REQUIRED_TAR_ENTRIES) {
    if (!entries.has(required)) {
      throw new Error(`Missing required tarball entry: ${required}`);
    }
  }
  for (const entry of entries) {
    if (entry.startsWith("package/tests/")) {
      throw new Error(`ERROR: tests/ must not be included in release tarball (found ${entry})`);
    }
  }

  console.log("[3/4] Unpacking tarball and verifying bin/spec2agent...");
  const unpackDir = path.join(tmpDir, "unpacked");
  fs.mkdirSync(unpackDir, { recursive: true });
  const extractRes = runCommand("tar", ["-xzf", tgzPath, "-C", unpackDir], tmpDir);
  assertOk(extractRes, "tar -xzf");

  const pkgDir = path.join(unpackDir, "package");
  fs.symlinkSync(
    path.join(REPO_ROOT, "node_modules"),
    path.join(pkgDir, "node_modules"),
    IS_WIN ? "junction" : "dir",
  );

  const binPath = path.join(pkgDir, "bin", "spec2agent");
  if (!fs.existsSync(binPath)) {
    throw new Error(`Missing unpacked CLI binary: ${binPath}`);
  }
  if (!IS_WIN) {
    fs.accessSync(binPath, fs.constants.X_OK);
  }

  console.log("[4/4] Running offline CLI binary smoke suite...");
  const workDir = path.join(tmpDir, "work");
  fs.mkdirSync(workDir, { recursive: true });

  const apiMd = path.join(workDir, "api.md");
  fs.writeFileSync(
    apiMd,
    "# Billing API\n\n## Create Invoice\nPOST /v1/invoices creates a billing invoice.\n",
    "utf8",
  );

  const petstoreJson = path.join(workDir, "petstore.json");
  fs.writeFileSync(
    petstoreJson,
    JSON.stringify(
      {
        openapi: "3.0.3",
        info: { title: "Smoke Petstore", version: "1.0.0" },
        paths: {
          "/v1/pets": {
            get: {
              operationId: "listPets",
              summary: "List pets",
              responses: {
                "200": {
                  description: "ok",
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        properties: {
                          customerEmail: { type: "string" },
                          status: { type: "string" },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        provenance: {
          artifactId: "smoke-petstore",
          sourcePath: "petstore.json",
          contentHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          producer: "release-smoke",
          producedAt: "2026-12-18T00:00:00Z",
          pageOrLineRef: "L1",
        },
      },
      null,
      2,
    ),
    "utf8",
  );

  const sampleTs = path.join(workDir, "sample.ts");
  fs.writeFileSync(
    sampleTs,
    'export interface Pet { id: string; name: string; }\nexport function getPet(id: string): Pet { return { id, name: "Rex" }; }\n',
    "utf8",
  );

  const samplePy = path.join(workDir, "sample.py");
  fs.writeFileSync(
    samplePy,
    "def list_orders(limit: int = 10) -> list[dict]:\n    return []\n",
    "utf8",
  );

  const kbDb = path.join(workDir, "kb.sqlite");

  runCliJson(
    binPath,
    ["exit-codes", "--json"],
    workDir,
    "exit-codes",
    (d) => d?.ok === true && Array.isArray(d.data) && d.data.length >= 10,
  );
  runCliJson(
    binPath,
    ["describe", "--json"],
    workDir,
    "describe",
    (d) => d?.ok === true && Array.isArray(d.data?.commands) && d.data.commands.length >= 16,
  );
  runCliJson(
    binPath,
    ["--workdir", workDir, "parse", "--input", apiMd, "--json"],
    workDir,
    "parse",
    (d) => d?.ok === true && d.data?.format === "markdown",
  );
  runCliJson(
    binPath,
    ["--workdir", workDir, "read-code", "--entry", sampleTs, "--lang", "ts", "--no-call-graph", "--json"],
    workDir,
    "read-code (ts)",
    (d) => d?.ok === true,
  );
  runCliJson(
    binPath,
    ["--workdir", workDir, "read-code", "--entry", samplePy, "--lang", "python", "--no-call-graph", "--json"],
    workDir,
    "read-code (python)",
    (d) => d?.ok === true,
  );
  runCliJson(
    binPath,
    [
      "--workdir", workDir,
      "export-rag",
      "--input", apiMd,
      "--output", path.join(workDir, "rag"),
      "--chunker", "module",
      "--embedding-engine", "local-onnx",
      "--json",
    ],
    workDir,
    "export-rag",
    (d) => d?.ok === true && d.data?.degraded === null,
  );
  runCliJson(
    binPath,
    [
      "--workdir", workDir,
      "ingest",
      "--source", apiMd,
      "--domain", "api",
      "--db", kbDb,
      "--embedding-engine", "local-onnx",
      "--json",
    ],
    workDir,
    "ingest",
    (d) => d?.ok === true,
  );
  runCliJson(
    binPath,
    [
      "--workdir", workDir,
      "kb", "query",
      "--q", "billing invoice",
      "--domain", "api",
      "--db", kbDb,
      "--retrieval", "bm25-memory",
      "--json",
    ],
    workDir,
    "kb query",
    (d) => d?.ok === true && Array.isArray(d.data?.hits) && d.data.hits.length >= 1,
  );
  runCliJson(
    binPath,
    [
      "--workdir", workDir,
      "package",
      "--input", petstoreJson,
      "--clients", "all",
      "--output", path.join(workDir, "pkg"),
      "--json",
    ],
    workDir,
    "package",
    (d) => d?.ok === true && d.data?.parity?.ok === true,
  );
  runCliJson(
    binPath,
    ["--workdir", workDir, "preview", "--input", petstoreJson, "--output", path.join(workDir, "preview"), "--json"],
    workDir,
    "preview",
    (d) => d?.ok === true,
  );
  runCliJson(
    binPath,
    [
      "--workdir", workDir,
      "gen-mock",
      "--input", petstoreJson,
      "--strategy", "semantic",
      "--output", path.join(workDir, "mocks"),
      "--json",
    ],
    workDir,
    "gen-mock",
    (d) => d?.ok === true,
  );
  runCliJson(
    binPath,
    [
      "--workdir", workDir,
      "gen-eval",
      "--input", petstoreJson,
      "--output", path.join(workDir, "eval"),
      "--target", "mock",
      "--json",
    ],
    workDir,
    "gen-eval",
    (d) => d?.ok === true,
  );
  const mcpRes = runCommand(
    process.execPath,
    [binPath, "--workdir", workDir, "mcp", "--transport", "http", "--json"],
    workDir,
  );
  if (mcpRes.status !== 8) {
    throw new Error(
      `Expected exit code 8 for mcp --transport http without auth token, got ${mcpRes.status}`,
    );
  }

  console.log(`PASS: Release tarball (${tgzName}) and unpacked CLI binary smoke verified cleanly.`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
