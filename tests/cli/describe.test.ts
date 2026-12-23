import { describe, expect, it } from "vitest";
import { DescribeManifestSchema } from "../../src/cli/commands/describe-cmd.js";
import { createDefaultDispatcher, runCli } from "../../src/cli/main.js";
import { ExitCodeRegistry } from "../../src/core/exit-codes.js";
import { SELF_MCP_TOOLS } from "../../src/mcp/tool-registry.js";

function createMemoryStreams() {
  let stdout = "";
  let stderr = "";
  return {
    stdout: {
      write: (chunk: string | Uint8Array) => {
        stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    },
    stderr: {
      write: (chunk: string | Uint8Array) => {
        stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

describe("CLI introspection `describe` command (Issue #21 Slice 3)", () => {
  it("outputs a schema-valid JSON manifest covering all commands, exit codes 0..9, and 11 Self-MCP tools", async () => {
    const streams = createMemoryStreams();
    const code = await runCli(["describe", "--json"], streams);
    expect(code).toBe(0);
    expect(streams.getStderr()).toBe("");

    const envelope = JSON.parse(streams.getStdout().trim()) as {
      ok: boolean;
      command: string;
      data: unknown;
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.command).toBe("describe");

    const manifest = DescribeManifestSchema.parse(envelope.data);
    expect(manifest.name).toBe("@viggo-pod/spec2agent");
    expect(manifest.platforms).toEqual(["darwin", "linux", "win32"]);

    // Global flags
    const globalNames = manifest.globalFlags.map((f) => f.name);
    expect(globalNames).toEqual(
      expect.arrayContaining(["--json", "--ndjson", "--format", "--dry-run", "--workdir"]),
    );

    // 100% registered command coverage including describe and reserved publish
    const registeredNames = createDefaultDispatcher()
      .listCommands()
      .map((c) => c.name)
      .sort();
    expect(manifest.commands.map((c) => c.name).sort()).toEqual(registeredNames);

    const publishCmd = manifest.commands.find((c) => c.name === "publish");
    expect(publishCmd?.status).toBe("reserved");
    expect(publishCmd?.mutatingOrIo).toBe(true);
    expect(publishCmd?.wave).toBe("Optional Wave O1/O2");

    for (const cmd of manifest.commands) {
      if (cmd.name !== "publish") {
        expect(cmd.status).toBe("implemented");
      }
    }

    // Exit codes 0..9 parity
    const registryCodes = ExitCodeRegistry.list();
    expect(manifest.exitCodes).toHaveLength(10);
    expect(manifest.exitCodes.map((e) => e.exitCode)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(manifest.exitCodes.map((e) => e.code)).toEqual(registryCodes.map((e) => e.code));

    // 11 Self-MCP tools parity
    expect(manifest.mcpTools).toHaveLength(13);
    expect(manifest.mcpTools.map((t) => t.name).sort()).toEqual(
      SELF_MCP_TOOLS.map((t) => t.name).sort(),
    );
  });

  it("supports --command filter and rejects unknown command with exit code 2", async () => {
    const okStreams = createMemoryStreams();
    const okCode = await runCli(["describe", "--command", "parse", "--json"], okStreams);
    expect(okCode).toBe(0);
    const okEnv = JSON.parse(okStreams.getStdout().trim()) as { data: unknown };
    const manifest = DescribeManifestSchema.parse(okEnv.data);
    expect(manifest.commands).toHaveLength(1);
    expect(manifest.commands[0]?.name).toBe("parse");
    expect(manifest.commands[0]?.flags.map((f) => f.name)).toEqual(
      expect.arrayContaining(["--input", "--url", "--emit", "--ocr", "--output"]),
    );
    expect(manifest.mcpTools).toHaveLength(1);
    expect(manifest.mcpTools[0]?.name).toBe("spec2agent_parse");

    const errStreams = createMemoryStreams();
    const errCode = await runCli(["describe", "--command", "does-not-exist", "--json"], errStreams);
    expect(errCode).toBe(2);
    expect(errStreams.getStdout()).toBe("");
    const errEnv = JSON.parse(errStreams.getStderr().trim()) as { error: { code: string } };
    expect(errEnv.error.code).toBe("INVALID_ARGUMENT");
  });

  it("renders human-readable text, valid --ndjson records, and supports --dry-run", async () => {
    const textStreams = createMemoryStreams();
    expect(await runCli(["describe"], textStreams)).toBe(0);
    const text = textStreams.getStdout();
    expect(text).toContain("GLOBAL FLAGS");
    expect(text).toContain("COMMANDS");
    expect(text).toContain("EXIT CODES");
    expect(text).toContain("MCP TOOLS");
    expect(text).toContain("publish");
    expect(text).toContain("reserved");

    const ndjsonStreams = createMemoryStreams();
    expect(await runCli(["describe", "--ndjson"], ndjsonStreams)).toBe(0);
    const lines = ndjsonStreams
      .getStdout()
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string; commandCount?: number });
    expect(lines.every((l) => l.type === "item" || l.type === "summary")).toBe(true);
    expect(lines[lines.length - 1]?.type).toBe("summary");
    expect(lines[lines.length - 1]?.commandCount).toBe(
      createDefaultDispatcher().listCommands().length,
    );

    const dryStreams = createMemoryStreams();
    expect(await runCli(["describe", "--dry-run", "--json"], dryStreams)).toBe(0);
    const dryEnv = JSON.parse(dryStreams.getStdout().trim()) as {
      data: { dryRun: boolean; implemented: boolean };
    };
    expect(dryEnv.data.dryRun).toBe(true);
    expect(dryEnv.data.implemented).toBe(true);
  });
});
