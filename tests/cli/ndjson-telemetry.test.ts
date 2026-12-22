import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../../src/cli/main.js";
import { EnvelopeFormatter, type StageTelemetryEvent } from "../../src/core/envelope.js";
import { CommandDispatcher } from "../../src/dispatcher/command-dispatcher.js";

function createMemoryStreams() {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  return {
    stdout: {
      write: (chunk: string | Uint8Array) => {
        stdoutChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
        return true;
      },
    },
    stderr: {
      write: (chunk: string | Uint8Array) => {
        stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
        return true;
      },
    },
    getStdout: () => stdoutChunks.join(""),
    getStderr: () => stderrChunks.join(""),
    stdoutChunks,
  };
}

describe("staged real-time --ndjson telemetry (Issue #21 Slice 2)", () => {
  it("emitStage writes JSON lines only in ndjson mode and redacts secrets", () => {
    const streams = createMemoryStreams();
    const formatter = new EnvelopeFormatter(streams);
    const event: StageTelemetryEvent = {
      type: "stage",
      command: "parse",
      stage: "classify",
      status: "completed",
      duration_ms: 12,
      detail: { auth: "Bearer super-secret-token-12345" },
      timestamp: "2026-12-21T00:00:00.000Z",
    };

    formatter.emitStage("json", event);
    formatter.emitStage("text", event);
    expect(streams.getStdout()).toBe("");
    expect(streams.getStderr()).toBe("");

    formatter.emitStage("ndjson", event);
    const parsed = JSON.parse(streams.getStdout().trim()) as StageTelemetryEvent;
    expect(parsed.type).toBe("stage");
    expect(parsed.command).toBe("parse");
    expect(JSON.stringify(parsed.detail)).not.toContain("super-secret-token-12345");
  });

  it("streams stage events before final summary in --ndjson and stays silent in --json", async () => {
    const ndjsonStreams = createMemoryStreams();
    const dispatcher = new CommandDispatcher({
      formatter: new EnvelopeFormatter(ndjsonStreams),
      now: () => 1_700_000_000_000,
    });
    dispatcher.register({
      name: "demo-stage",
      description: "Demo staged command",
      implemented: true,
      mutatingOrIo: false,
      handler: (ctx) => {
        ctx.emitStage?.({ stage: "step1", status: "started" });
        ctx.emitStage?.({ stage: "step1", status: "completed", duration_ms: 5 });
        return { data: { ok: 1 } };
      },
    });

    const ndjsonOutcome = await dispatcher.dispatch(["demo-stage", "--ndjson"]);
    expect(ndjsonOutcome.exitCode).toBe(0);
    expect(ndjsonStreams.getStderr()).toBe("");
    const lines = ndjsonStreams
      .getStdout()
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ type: "stage", command: "demo-stage", stage: "step1", status: "started" });
    expect(lines[1]).toMatchObject({ type: "stage", command: "demo-stage", stage: "step1", status: "completed", duration_ms: 5 });
    expect(lines[2]).toMatchObject({ type: "summary", command: "demo-stage" });

    // --json mode must stay a single valid JSON envelope with zero stage leakage
    const jsonStreams = createMemoryStreams();
    const jsonDispatcher = new CommandDispatcher({
      formatter: new EnvelopeFormatter(jsonStreams),
    });
    jsonDispatcher.register({
      name: "demo-stage",
      description: "Demo staged command",
      implemented: true,
      mutatingOrIo: false,
      handler: (ctx) => {
        ctx.emitStage?.({ stage: "step1", status: "started" });
        return { data: { ok: 1 } };
      },
    });
    const jsonOutcome = await jsonDispatcher.dispatch(["demo-stage", "--json"]);
    expect(jsonOutcome.exitCode).toBe(0);
    const envelope = JSON.parse(jsonStreams.getStdout().trim()) as { ok: boolean; data: { ok: number } };
    expect(envelope.ok).toBe(true);
    expect(envelope.data.ok).toBe(1);
  });

  it("emits staged telemetry for parse --ndjson while keeping parse --json clean", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-ndjson-parse-"));
    try {
      const mdPath = path.join(tmpDir, "api.md");
      await fs.writeFile(mdPath, "# Demo API\n\n## GET /v1/ping\nReturns pong.\n", "utf8");

      const ndjsonStreams = createMemoryStreams();
      const code1 = await runCli(
        ["parse", "--input", mdPath, "--workdir", tmpDir, "--ndjson"],
        ndjsonStreams,
      );
      expect(code1).toBe(0);
      expect(ndjsonStreams.getStderr()).toBe("");
      const records = ndjsonStreams
        .getStdout()
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>);
      const stages = records.filter((r) => r.type === "stage");
      expect(stages.some((s) => s.stage === "classify" && s.status === "completed")).toBe(true);
      expect(stages.some((s) => s.stage === "parse" && s.status === "started")).toBe(true);
      expect(stages.some((s) => s.stage === "parse" && s.status === "completed")).toBe(true);
      expect(records[records.length - 1]?.type).toBe("summary");

      const jsonStreams = createMemoryStreams();
      const code2 = await runCli(
        ["parse", "--input", mdPath, "--workdir", tmpDir, "--json"],
        jsonStreams,
      );
      expect(code2).toBe(0);
      const env = JSON.parse(jsonStreams.getStdout().trim()) as { ok: boolean };
      expect(env.ok).toBe(true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("emits staged telemetry for read-code --ndjson", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-ndjson-readcode-"));
    try {
      const tsPath = path.join(tmpDir, "routes.ts");
      await fs.writeFile(
        tsPath,
        'export function getHealth() { return { status: "ok" }; }\n',
        "utf8",
      );

      const streams = createMemoryStreams();
      const code = await runCli(
        ["read-code", "--entry", tsPath, "--no-call-graph", "--workdir", tmpDir, "--ndjson"],
        streams,
      );
      expect(code).toBe(0);
      expect(streams.getStderr()).toBe("");
      const records = streams
        .getStdout()
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>);
      const stageNames = records.filter((r) => r.type === "stage").map((r) => `${r.stage}:${r.status}`);
      expect(stageNames).toContain("scan:started");
      expect(stageNames).toContain("scan:completed");
      expect(stageNames).toContain("ast:started");
      expect(stageNames).toContain("ast:completed");
      expect(stageNames).toContain("fuse:started");
      expect(stageNames).toContain("fuse:completed");
      expect(records[records.length - 1]?.type).toBe("summary");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
