import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runOpenApiMcpGenerator } from "../../../src/assets/packager/openapi-mcp-gen-adapter.js";
import { WireError } from "../../../src/core/exit-codes.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

describe("assets/packager/openapi-mcp-gen-adapter", () => {
  it("throws DEPENDENCY_MISSING (exit code 5) when openapi-mcp-generator binary is absent", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-omg-miss-"));
    tempDirs.push(tmp);
    const specPath = path.join(tmp, "spec.json");
    await fs.writeFile(specPath, "{}", "utf8");

    await expect(
      runOpenApiMcpGenerator({
        inputPath: specPath,
        outputDir: path.join(tmp, "out"),
        workdir: tmp,
        serverName: "demo-api",
        command: "nonexistent-openapi-mcp-generator-bin-xyz",
      }),
    ).rejects.toMatchObject({
      code: "DEPENDENCY_MISSING",
      exitCode: 5,
    });
  });

  it("delegates to configured executable and collects generated files inside workdir", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-omg-ok-"));
    tempDirs.push(tmp);
    const specPath = path.join(tmp, "spec.json");
    await fs.writeFile(specPath, '{"openapi":"3.0.3"}', "utf8");

    let fakeBin: string;
    if (process.platform === "win32") {
      const jsFile = path.join(tmp, "fake-omg.mjs");
      await fs.writeFile(
        jsFile,
        [
          'import fs from "node:fs";',
          'import path from "node:path";',
          'const idx = process.argv.indexOf("--output");',
          'const out = idx >= 0 ? process.argv[idx + 1] : "";',
          'fs.mkdirSync(out, { recursive: true });',
          'fs.writeFileSync(path.join(out, "package.json"), JSON.stringify({ name: "demo-mcp" }));',
          'fs.writeFileSync(path.join(out, "index.ts"), "// generated\\n");',
        ].join("\n"),
        "utf8",
      );
      fakeBin = path.join(tmp, "fake-omg.cmd");
      await fs.writeFile(fakeBin, '@echo off\r\n"%~dp0\\fake-omg.mjs" %*\r\n', "utf8");
    } else {
      fakeBin = path.join(tmp, "fake-omg.sh");
      await fs.writeFile(
        fakeBin,
        [
          "#!/bin/sh",
          "set -e",
          "OUT=''",
          'while [ "$#" -gt 0 ]; do',
          '  if [ "$1" = "--output" ]; then OUT="$2"; shift 2; else shift 1; fi',
          "done",
          'mkdir -p "$OUT"',
          'printf \'{"name":"demo-mcp"}\' > "$OUT/package.json"',
          'printf \'// generated\\n\' > "$OUT/index.ts"',
        ].join("\n"),
        { mode: 0o755 },
      );
    }

    const outDir = path.join(tmp, "mcp-ts");
    const res = await runOpenApiMcpGenerator({
      inputPath: specPath,
      outputDir: outDir,
      workdir: tmp,
      serverName: "demo-api",
      baseUrl: "http://127.0.0.1:3000",
      command: fakeBin,
    });

    expect(res.generator).toBe("openapi-mcp-generator");
    expect(res.serverName).toBe("demo-api");
    expect(res.generatedFiles).toEqual(["index.ts", "package.json"]);
  });

  it("blocks output paths escaping workdir with PERMISSION_DENIED (exit code 8)", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-omg-esc-"));
    tempDirs.push(tmp);
    const specPath = path.join(tmp, "spec.json");
    await fs.writeFile(specPath, "{}", "utf8");

    try {
      await runOpenApiMcpGenerator({
        inputPath: specPath,
        outputDir: path.resolve(tmp, "..", "spec2agent-escape-omg"),
        workdir: tmp,
        serverName: "demo-api",
        command: "nonexistent-bin",
      });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(WireError);
      expect((err as WireError).code).toBe("PERMISSION_DENIED");
      expect((err as WireError).exitCode).toBe(8);
    }
  });

  it("rejects leading-dash serverName and non-http baseUrl with INVALID_ARGUMENT", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-omg-arg-"));
    tempDirs.push(tmp);
    const specPath = path.join(tmp, "spec.json");
    await fs.writeFile(specPath, "{}", "utf8");

    await expect(
      runOpenApiMcpGenerator({
        inputPath: specPath,
        outputDir: path.join(tmp, "out"),
        workdir: tmp,
        serverName: "--inject-flag",
        command: "nonexistent-bin",
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });

    await expect(
      runOpenApiMcpGenerator({
        inputPath: specPath,
        outputDir: path.join(tmp, "out"),
        workdir: tmp,
        serverName: "demo-api",
        baseUrl: "javascript:alert(1)",
        command: "nonexistent-bin",
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});
