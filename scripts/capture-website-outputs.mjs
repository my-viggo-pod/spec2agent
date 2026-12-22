#!/usr/bin/env node
/**
 * Runs real `bin/spec2agent` commands against `website/fixtures/` and captures
 * genuine text, JSON, and NDJSON outputs into `website/data/captured-cli-outputs.json`.
 *
 * Usage:
 *   npm run build && node --no-warnings scripts/capture-website-outputs.mjs
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const BIN_PATH = path.join(REPO_ROOT, "bin", "spec2agent");
const FIXTURES_DIR = path.join(REPO_ROOT, "website", "fixtures");
const OUT_FILE = path.join(REPO_ROOT, "website", "data", "captured-cli-outputs.json");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-site-capture-"));
const workDir = path.join(tmpDir, "work");
fs.mkdirSync(workDir, { recursive: true });

// Copy fixtures into isolated temp workdir so the repo stays clean
for (const f of fs.readdirSync(FIXTURES_DIR)) {
  fs.copyFileSync(path.join(FIXTURES_DIR, f), path.join(workDir, f));
}

function sanitize(str) {
  if (!str) return "";
  return str
    .replaceAll(workDir, ".")
    .replaceAll(tmpDir, "/tmp/spec2agent-capture")
    .replaceAll(REPO_ROOT, ".")
    .replace(/"traceId":"[0-9a-f-]+"/g, '"traceId":"captured-trace-0001"')
    .replace(/"traceId":\s*"[0-9a-f-]+"/g, '"traceId": "captured-trace-0001"')
    .replace(/"durationMs":\d+/g, '"durationMs":0')
    .trimEnd();
}

function runCliRaw(args) {
  try {
    const stdout = execFileSync(process.execPath, ["--no-warnings", BIN_PATH, ...args], {
      cwd: workDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    });
    return { exitCode: 0, stdout: sanitize(stdout), stderr: "" };
  } catch (err) {
    return {
      exitCode: typeof err.status === "number" ? err.status : 1,
      stdout: sanitize(err.stdout?.toString("utf8") || ""),
      stderr: sanitize(err.stderr?.toString("utf8") || ""),
    };
  }
}

function captureCommand(id, displayCmd, baseArgs) {
  const wdArgs = [...baseArgs, "--workdir", "."];
  const textRes = runCliRaw(wdArgs);
  const jsonRes = runCliRaw([...wdArgs, "--json"]);
  const ndjsonRes = runCliRaw([...wdArgs, "--ndjson"]);
  let parsedJson = null;
  try {
    const raw = jsonRes.stdout || jsonRes.stderr;
    if (raw) parsedJson = JSON.parse(raw);
  } catch {
    parsedJson = null;
  }
  return {
    id,
    displayCmd,
    exitCode: textRes.exitCode,
    text: textRes.stdout || textRes.stderr,
    json: jsonRes.stdout || jsonRes.stderr,
    jsonParsed: parsedJson,
    ndjson: ndjsonRes.stdout || ndjsonRes.stderr,
    verified: true,
    nodeVersion: process.version,
  };
}

const results = {};

try {
  // 1. parse
  results["parse"] = captureCommand(
    "parse",
    "spec2agent parse --input payments-openapi.yaml --emit ir --output ./out/parse",
    ["parse", "--input", "payments-openapi.yaml", "--emit", "ir", "--output", "./out/parse"]
  );

  // 2. read-code
  results["read-code"] = captureCommand(
    "read-code",
    "spec2agent read-code --entry payments.ts --lang ts --emit all --with-call-graph --with-mindmap --out-dir ./out/code",
    ["read-code", "--entry", "payments.ts", "--lang", "ts", "--emit", "all", "--with-call-graph", "--with-mindmap", "--out-dir", "./out/code"]
  );

  // 3. export-rag
  results["export-rag"] = captureCommand(
    "export-rag",
    "spec2agent export-rag --input payments-openapi.yaml --output ./out/rag --emit both --domain api",
    ["export-rag", "--input", "payments-openapi.yaml", "--output", "./out/rag", "--emit", "both", "--domain", "api"]
  );

  // 4. ingest
  results["ingest"] = captureCommand(
    "ingest",
    "spec2agent ingest --source payments-openapi.yaml --domain api --driver local-sqlite --db ./out/kb.sqlite",
    ["ingest", "--source", "payments-openapi.yaml", "--domain", "api", "--driver", "local-sqlite", "--db", "./out/kb.sqlite"]
  );

  // 5. kb sync
  results["kb sync"] = captureCommand(
    "kb sync",
    "spec2agent kb sync --target ./out/kb-sync --domain api --driver local-sqlite --db ./out/kb.sqlite",
    ["kb", "sync", "--target", "./out/kb-sync", "--domain", "api", "--driver", "local-sqlite", "--db", "./out/kb.sqlite"]
  );

  // 6. kb query
  results["kb query"] = captureCommand(
    "kb query",
    'spec2agent kb query --q "refund idempotency" --domain api --driver local-sqlite --db ./out/kb.sqlite --top-k 3',
    ["kb", "query", "--q", "refund idempotency", "--domain", "api", "--driver", "local-sqlite", "--db", "./out/kb.sqlite", "--top-k", "3"]
  );

  // 7. kb recall-test
  results["kb recall-test"] = captureCommand(
    "kb recall-test",
    "spec2agent kb recall-test --dataset payments-qa.jsonl --domain api --driver local-sqlite --db ./out/kb.sqlite --with-attribution",
    ["kb", "recall-test", "--dataset", "payments-qa.jsonl", "--domain", "api", "--driver", "local-sqlite", "--db", "./out/kb.sqlite", "--with-attribution"]
  );

  // 8. kb serve-dify (dry-run validation — safe & non-blocking)
  results["kb serve-dify"] = captureCommand(
    "kb serve-dify",
    "spec2agent kb serve-dify --host 127.0.0.1 --port 3810 --driver local-sqlite --db ./out/kb.sqlite --dry-run",
    ["kb", "serve-dify", "--host", "127.0.0.1", "--port", "3810", "--driver", "local-sqlite", "--db", "./out/kb.sqlite", "--dry-run"]
  );

  // 9. package
  results["package"] = captureCommand(
    "package",
    "spec2agent package --input payments-openapi.yaml --output ./out/assets --name payments-api --clients claude,vscode,cursor,codex,dify,github",
    ["package", "--input", "payments-openapi.yaml", "--output", "./out/assets", "--name", "payments-api", "--clients", "claude,vscode,cursor,codex,dify,github"]
  );

  // 10. preview
  results["preview"] = captureCommand(
    "preview",
    "spec2agent preview --input payments-openapi.yaml --output ./out/preview --renderer scalar --lang en",
    ["preview", "--input", "payments-openapi.yaml", "--output", "./out/preview", "--renderer", "scalar", "--lang", "en"]
  );

  // 11. lint
  results["lint"] = captureCommand(
    "lint",
    "spec2agent lint --input payments-openapi.yaml --engine builtin",
    ["lint", "--input", "payments-openapi.yaml", "--engine", "builtin"]
  );

  // 12. gen-mock
  results["gen-mock"] = captureCommand(
    "gen-mock",
    "spec2agent gen-mock --input payments-openapi.yaml --output ./out/mock --strategy semantic",
    ["gen-mock", "--input", "payments-openapi.yaml", "--output", "./out/mock", "--strategy", "semantic"]
  );

  // 13. gen-eval (generation mode, portable without external live server)
  results["gen-eval"] = captureCommand(
    "gen-eval",
    "spec2agent gen-eval --input payments-openapi.yaml --output ./out/eval --target mock",
    ["gen-eval", "--input", "payments-openapi.yaml", "--output", "./out/eval", "--target", "mock"]
  );

  // 14. mcp (dry-run validation — safe & non-blocking)
  results["mcp"] = captureCommand(
    "mcp",
    "spec2agent mcp --transport stdio --tool-mode individual --dry-run",
    ["mcp", "--transport", "stdio", "--tool-mode", "individual", "--dry-run"]
  );

  // 15. exit-codes
  results["exit-codes"] = captureCommand(
    "exit-codes",
    "spec2agent exit-codes",
    ["exit-codes"]
  );

  // 16. publish (real exit code 9 NOT_IMPLEMENTED)
  results["publish"] = captureCommand(
    "publish",
    "spec2agent publish",
    ["publish"]
  );

  // 17. describe (introspection command)
  results["describe"] = captureCommand(
    "describe",
    "spec2agent describe",
    ["describe"]
  );

  // 18. doctor (environment & worker diagnostics)
  results["doctor"] = captureCommand(
    "doctor",
    "spec2agent doctor",
    ["doctor"]
  );

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  const payload = {
    meta: {
      generator: "scripts/capture-website-outputs.mjs",
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      fixtureDir: "website/fixtures",
      commandCount: Object.keys(results).length,
      capturedFromRealBin: true,
    },
    commands: results,
  };
  fs.writeFileSync(OUT_FILE, JSON.stringify(payload, null, 2) + "\n", "utf8");

  console.log(`Captured ${Object.keys(results).length} real bin/spec2agent outputs -> ${path.relative(REPO_ROOT, OUT_FILE)}`);
  for (const [k, v] of Object.entries(results)) {
    console.log(`  [${v.exitCode}] ${k.padEnd(15)} text=${v.text.length}B json=${v.json.length}B ndjson=${v.ndjson.length}B`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
