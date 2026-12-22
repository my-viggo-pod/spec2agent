import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const BIN_PATH = path.join(REPO_ROOT, "bin/spec2agent");

function runCliProcess(args: string[]) {
  return spawnSync(process.execPath, [BIN_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
}

/**
 * 依据 SPEC2AGENT_SPEC_ROOT 定位 foundation/cli-wire-contract 规范文件：
 * 归档前优先读取活跃 Change，归档后自动切换至 openspec/specs/
 */
function resolveCliWireSpecPath(): string {
  const specRoot =
    process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
  const activeChangeSpec = path.join(
    specRoot,
    "openspec/changes/init-cli-wire-contract/specs/foundation/cli-wire-contract/spec.md",
  );
  if (fs.existsSync(activeChangeSpec)) {
    return activeChangeSpec;
  }
  const mainSpec = path.join(
    specRoot,
    "openspec/specs/foundation/cli-wire-contract/spec.md",
  );
  if (fs.existsSync(mainSpec)) {
    return mainSpec;
  }
  throw new Error(
    `Cannot locate foundation/cli-wire-contract/spec.md under ${specRoot}`,
  );
}

interface ParsedSpecExitEntry {
  exitCode: number;
  names: string[];
  retryable: boolean | null;
  risk: string;
}

/**
 * 从 spec.md 的 Canonical exit-code registry 段落解析 0..9 真值表
 */
function parseExitCodeTableFromSpec(specText: string): ParsedSpecExitEntry[] {
  const lineRegex =
    /`(\d+)`:\s*((?:`[A-Z0-9_]+`(?:\/`[A-Z0-9_]+`)?))\s*\((?:`retryable:\s*(null|true|false)`|`(null|true|false)`),\s*(?:`risk:\s*(none|low|medium|high)`|`(none|low|medium|high)`)\)/g;

  const parsed: ParsedSpecExitEntry[] = [];
  let match: RegExpExecArray | null;
  while ((match = lineRegex.exec(specText)) !== null) {
    const exitCode = Number(match[1]);
    const namesRaw = match[2] ?? "";
    const names = [...namesRaw.matchAll(/`([A-Z0-9_]+)`/g)].map((m) => m[1]!);
    const retryRaw = match[3] ?? match[4];
    const risk = (match[5] ?? match[6])!;
    const retryable = retryRaw === "null" ? null : retryRaw === "true";
    parsed.push({ exitCode, names, retryable, risk });
  }
  return parsed.sort((a, b) => a.exitCode - b.exitCode);
}

describe("TC-12 CLI Wire Contract E2E & Spec-Code Parity", () => {
  it("runs bin/spec2agent exit-codes --json offline and emits valid envelope", () => {
    const res = runCliProcess(["exit-codes", "--json"]);
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");

    const envelope = JSON.parse(res.stdout);
    expect(envelope.ok).toBe(true);
    expect(envelope.command).toBe("exit-codes");
    expect(envelope.schemaVersion).toBe("1.0");
    expect(envelope.meta.degraded).toBeNull();
    expect(typeof envelope.meta.durationMs).toBe("number");
    expect(typeof envelope.meta.traceId).toBe("string");
    expect(envelope.data).toHaveLength(10);
  });

  it("runs bin/spec2agent exit-codes --ndjson with valid typed NDJSON lines", () => {
    const res = runCliProcess(["exit-codes", "--ndjson"]);
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");

    const lines = res.stdout.trim().split("\n");
    expect(lines).toHaveLength(11);
    for (const line of lines) {
      const record = JSON.parse(line);
      expect(["progress", "item", "summary"]).toContain(record.type);
    }
  });

  it("rejects --json --ndjson conflict with exit 2 and empty stdout", () => {
    const res = runCliProcess(["exit-codes", "--json", "--ndjson"]);
    expect(res.status).toBe(2);
    expect(res.stdout).toBe("");

    const errEnv = JSON.parse(res.stderr);
    expect(errEnv.ok).toBe(false);
    expect(errEnv.error.code).toBe("INVALID_ARGUMENT");
    expect(errEnv.error.exit_code).toBe(2);
    expect(errEnv.error.retryable).toBe(false);
  });

  it("isolates stderr diagnostics for unimplemented stubs in both json and text modes", () => {
    const jsonRes = runCliProcess(["publish", "--json"]);
    expect(jsonRes.status).toBe(9);
    expect(jsonRes.stdout).toBe("");
    const errEnv = JSON.parse(jsonRes.stderr);
    expect(errEnv.ok).toBe(false);
    expect(errEnv.error.code).toBe("NOT_IMPLEMENTED");
    expect(errEnv.error.exit_code).toBe(9);
    expect(errEnv.error.retryable).toBe(false);

    const textRes = runCliProcess(["publish"]);
    expect(textRes.status).toBe(9);
    expect(textRes.stdout).toBe("");
    expect(textRes.stderr).toContain("NOT_IMPLEMENTED");
    expect(() => JSON.parse(textRes.stderr)).toThrow();
  });

  it("blocks path traversal outside --workdir and preserves --dry-run zero side effects", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec2agent-tc12-"));
    try {
      const escapeRes = runCliProcess([
        "preview",
        "--workdir",
        tmpDir,
        "--output",
        "/etc/passwd",
        "--json",
      ]);
      expect(escapeRes.status).toBe(8);
      expect(escapeRes.stdout).toBe("");
      const escapeErr = JSON.parse(escapeRes.stderr);
      expect(escapeErr.error.code).toBe("PERMISSION_DENIED");
      expect(escapeErr.error.exit_code).toBe(8);

      const dryRes = runCliProcess([
        "preview",
        "--dry-run",
        "--workdir",
        tmpDir,
        "--output",
        "out.json",
        "--json",
      ]);
      expect(dryRes.status).toBe(0);
      expect(dryRes.stderr).toBe("");
      expect(fs.existsSync(path.join(tmpDir, "out.json"))).toBe(false);
      const dryEnv = JSON.parse(dryRes.stdout);
      expect(dryEnv.data.dryRun).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.skipIf(!hasSpecRepo())("matches canonical 0..9 exit codes in foundation/cli-wire-contract/spec.md (Spec-Code Parity)", () => {
    const specPath = resolveCliWireSpecPath();
    const specText = fs.readFileSync(specPath, "utf8");
    const specEntries = parseExitCodeTableFromSpec(specText);
    expect(specEntries).toHaveLength(10);

    const res = runCliProcess(["exit-codes", "--json"]);
    expect(res.status).toBe(0);
    const runtimeEntries: Array<{
      exitCode: number;
      code: string;
      aliases: string[];
      retryable: boolean | null;
      risk: string;
      description: string;
    }> = JSON.parse(res.stdout).data;

    expect(runtimeEntries).toHaveLength(specEntries.length);

    for (const specEntry of specEntries) {
      const actual = runtimeEntries.find((e) => e.exitCode === specEntry.exitCode);
      expect(actual).toBeDefined();
      const actualNames = [actual!.code, ...actual!.aliases];
      expect(actualNames).toEqual(specEntry.names);
      expect(actual!.retryable).toBe(specEntry.retryable);
      expect(actual!.risk).toBe(specEntry.risk);
      expect(actual!.description.length).toBeGreaterThan(0);
    }
  });
});
