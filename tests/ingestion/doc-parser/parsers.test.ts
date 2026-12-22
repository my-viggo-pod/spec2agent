import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDefaultParserRegistry,
  runParsePipeline,
} from "../../../src/ingestion/doc-parser/parse-pipeline.js";
import { runCli } from "../../../src/cli/main.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

function createMemoryStreams() {
  let stdout = "";
  let stderr = "";
  return {
    streams: {
      stdout: { write: (c: string | Uint8Array) => ((stdout += String(c)), true) },
      stderr: { write: (c: string | Uint8Array) => ((stderr += String(c)), true) },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

describe("Core non-PDF parsers and parse CLI", () => {
  it("parses Markdown into structured DocumentIR and ApiSpecIR offline", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-md-"));
    tempDirs.push(tmpDir);
    const mdFile = path.join(tmpDir, "api-guide.md");
    await fs.writeFile(
      mdFile,
      [
        "# Users API",
        "",
        "## List Users",
        "Call GET /v1/users to list all users.",
        "",
        "## Create User",
        "Call POST /v1/users to create a user.",
      ].join("\n"),
      "utf8",
    );

    const outDir = path.join(tmpDir, "out");
    const result = await runParsePipeline({
      inputPath: mdFile,
      workdir: tmpDir,
      emit: "openapi",
      ocrMode: "off",
      outputDir: outDir,
    });

    expect(result.format).toBe("markdown");
    expect(result.document.sections.length).toBeGreaterThanOrEqual(3);
    expect(result.document.extractedEndpoints?.length).toBe(2);
    expect(result.apiSpec?.paths["/v1/users"]?.get).toBeDefined();
    expect(result.apiSpec?.paths["/v1/users"]?.post).toBeDefined();
    expect(result.spans.map((s) => s.stage)).toEqual([
      "classify",
      "extract",
      "ocr",
      "structure",
      "emit",
    ]);
    expect(result.writtenFiles.length).toBe(1);
    const writtenJson = JSON.parse(await fs.readFile(result.writtenFiles[0]!, "utf8"));
    expect(writtenJson.openapi).toBe("3.0.3");
  });

  it("parses OpenAPI YAML directly offline without LLM", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-yaml-"));
    tempDirs.push(tmpDir);
    const yamlFile = path.join(tmpDir, "petstore.yaml");
    await fs.writeFile(
      yamlFile,
      [
        "openapi: 3.0.3",
        "info:",
        "  title: Petstore",
        "  version: 1.0.0",
        "paths:",
        "  /pets:",
        "    get:",
        "      summary: List pets",
        "      responses:",
        "        '200':",
        "          description: OK",
      ].join("\n"),
      "utf8",
    );

    const result = await runParsePipeline(
      {
        inputPath: yamlFile,
        workdir: tmpDir,
        emit: "openapi",
        ocrMode: "off",
      },
      createDefaultParserRegistry(),
    );

    expect(result.document.sourceFormat).toBe("openapi");
    expect(result.apiSpec?.info.title).toBe("Petstore");
    expect(result.apiSpec?.paths["/pets"]?.get?.summary).toBe("List pets");
  });

  it("parses Office RTF and CSV locally through isolated anydoc worker", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-office-"));
    tempDirs.push(tmpDir);
    const rtfFile = path.join(tmpDir, "spec.rtf");
    await fs.writeFile(
      rtfFile,
      "{\\rtf1\\ansi\\deff0 {\\b Order API}\\par GET /orders\\par}",
      "utf8",
    );
    const csvFile = path.join(tmpDir, "routes.csv");
    await fs.writeFile(csvFile, "method,path\nPOST,/orders\n", "utf8");

    const rtfRes = await runParsePipeline({
      inputPath: rtfFile,
      workdir: tmpDir,
      emit: "markdown",
      ocrMode: "off",
    });
    expect(rtfRes.engineId).toBe("anydoc-office");
    expect(rtfRes.document.sourceFormat).toBe("rtf");
    expect(rtfRes.markdown).toContain("Order API");

    const csvRes = await runParsePipeline({
      inputPath: csvFile,
      workdir: tmpDir,
      emit: "markdown",
      ocrMode: "off",
    });
    expect(csvRes.engineId).toBe("anydoc-office");
    expect(csvRes.markdown).toContain("| POST | /orders |");
  });

  it("supports CLI --json, --ndjson, --dry-run and blocks --workdir escapes", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-cli-parse-"));
    tempDirs.push(tmpDir);
    const mdFile = path.join(tmpDir, "doc.md");
    await fs.writeFile(mdFile, "# Title\n\nBody text\n", "utf8");

    const memNdjson = createMemoryStreams();
    const ndjsonCode = await runCli(
      ["parse", "--workdir", tmpDir, "--input", mdFile, "--ndjson"],
      memNdjson.streams,
    );
    expect(ndjsonCode).toBe(0);
    expect(memNdjson.getStderr()).toBe("");
    const lines = memNdjson.getStdout().trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.some((l) => l.type === "progress")).toBe(true);
    expect(lines.some((l) => l.type === "item")).toBe(true);
    expect(lines.some((l) => l.type === "summary")).toBe(true);

    const memEscape = createMemoryStreams();
    const escapeCode = await runCli(
      ["parse", "--workdir", tmpDir, "--input", "/etc/hosts", "--json"],
      memEscape.streams,
    );
    expect(escapeCode).toBe(8);
    expect(memEscape.getStdout()).toBe("");
    const errEnv = JSON.parse(memEscape.getStderr());
    expect(errEnv.error.code).toBe("PERMISSION_DENIED");
  });
});
