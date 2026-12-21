import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import type { ApiSpecIR } from "../../src/ir/api-spec-ir.js";
import {
  runBuiltinOpenApiLint,
  runPrismMock,
  runRedoclyLint,
  runSchemathesisEval,
} from "../../src/verification/upstream-adapters.js";
import { runCapture } from "../helpers-cli.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

const SAMPLE_SPEC = {
  openapi: "3.0.3",
  info: { title: "Adapter Demo API", version: "1.0.0" },
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        responses: { "200": { description: "OK" } },
      },
    },
  },
};

describe("C17 Upstream Verification Adapters (Redocly / Prism / Schemathesis) & Pages Workflow", () => {
  it("falls back to builtin-lint in auto mode and returns exit code 5 when redocly is explicitly required but missing", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-c17-lint-"));
    tempDirs.push(tmp);
    const specFile = path.join(tmp, "openapi.json");
    await fs.writeFile(specFile, JSON.stringify(SAMPLE_SPEC), "utf8");

    const prevRedocly = process.env.APIFORGE_REDOCLY_BIN;
    process.env.APIFORGE_REDOCLY_BIN = path.join(tmp, "missing-redocly");
    try {
      const autoRun = await runCapture([
        "lint",
        "--workdir",
        tmp,
        "--input",
        specFile,
        "--json",
      ]);
      expect(autoRun.code).toBe(0);
      expect(autoRun.json.data.engine).toBe("builtin");
      expect(autoRun.json.data.degraded).toBe("builtin-lint");
      expect(autoRun.json.data.valid).toBe(true);
      expect(autoRun.json.data.endpointCount).toBe(1);

      const strictRun = await runCapture([
        "lint",
        "--workdir",
        tmp,
        "--input",
        specFile,
        "--strict",
        "--json",
      ]);
      expect(strictRun.code).toBe(5);
      expect(strictRun.json.error.code).toBe("DEPENDENCY_MISSING");

      const redoclyRun = await runCapture([
        "lint",
        "--workdir",
        tmp,
        "--input",
        specFile,
        "--engine",
        "redocly",
        "--json",
      ]);
      expect(redoclyRun.code).toBe(5);
      expect(redoclyRun.json.error.code).toBe("DEPENDENCY_MISSING");
    } finally {
      if (prevRedocly === undefined) delete process.env.APIFORGE_REDOCLY_BIN;
      else process.env.APIFORGE_REDOCLY_BIN = prevRedocly;
    }
  });

  it("returns exit code 5 (DEPENDENCY_MISSING) when prism or schemathesis is explicitly requested but missing", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-c17-deps-"));
    tempDirs.push(tmp);
    const specFile = path.join(tmp, "openapi.json");
    await fs.writeFile(specFile, JSON.stringify(SAMPLE_SPEC), "utf8");

    const prevPrism = process.env.APIFORGE_PRISM_BIN;
    const prevSt = process.env.APIFORGE_SCHEMATHESIS_BIN;
    process.env.APIFORGE_PRISM_BIN = path.join(tmp, "missing-prism");
    process.env.APIFORGE_SCHEMATHESIS_BIN = path.join(tmp, "missing-schemathesis");
    try {
      const prismRun = await runCapture([
        "gen-mock",
        "--workdir",
        tmp,
        "--input",
        specFile,
        "--engine",
        "prism",
        "--json",
      ]);
      expect(prismRun.code).toBe(5);
      expect(prismRun.json.error.code).toBe("DEPENDENCY_MISSING");

      const stRun = await runCapture([
        "gen-eval",
        "--workdir",
        tmp,
        "--input",
        specFile,
        "--output",
        path.join(tmp, "eval-out"),
        "--target",
        "live",
        "--base-url",
        "http://127.0.0.1:4000",
        "--engine",
        "schemathesis",
        "--json",
      ]);
      expect(stRun.code).toBe(5);
      expect(stRun.json.error.code).toBe("DEPENDENCY_MISSING");
    } finally {
      if (prevPrism === undefined) delete process.env.APIFORGE_PRISM_BIN;
      else process.env.APIFORGE_PRISM_BIN = prevPrism;
      if (prevSt === undefined) delete process.env.APIFORGE_SCHEMATHESIS_BIN;
      else process.env.APIFORGE_SCHEMATHESIS_BIN = prevSt;
    }
  });

  it("validates builtin OpenAPI lint error & warning branches directly", () => {
    const badSpec = {
      openapi: "3.0.3",
      info: { title: " ", version: "" },
      paths: {
        "/a": {
          get: { operationId: "dupOp", responses: {} },
          post: { operationId: "dupOp", responses: { "200": { description: "OK" } } },
        },
        "/b": {
          delete: { responses: { "204": { description: "No Content" } } },
        },
      },
    } as unknown as ApiSpecIR;

    const res = runBuiltinOpenApiLint(badSpec);
    expect(res.valid).toBe(false);
    expect(res.endpointCount).toBe(3);
    expect(res.errors).toEqual(
      expect.arrayContaining([
        "info.title must not be empty",
        "info.version must not be empty",
        expect.stringContaining("Duplicate operationId 'dupOp'"),
      ]),
    );
    expect(res.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("missing responses definition"),
        expect.stringContaining("missing operationId"),
      ]),
    );
  });

  it("parses redocly JSON problems, non-JSON stderr fallback, prism args, and schemathesis pass/fail via shim binaries", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-c17-shim-"));
    tempDirs.push(tmp);
    const specFile = path.join(tmp, "openapi.json");
    await fs.writeFile(specFile, JSON.stringify(SAMPLE_SPEC), "utf8");

    const writeShim = async (name: string, shBody: string, jsBody: string): Promise<string> => {
      if (process.platform === "win32") {
        const jsPath = path.join(tmp, `${name}.mjs`);
        const cmdPath = path.join(tmp, `${name}.cmd`);
        await fs.writeFile(jsPath, jsBody, "utf8");
        await fs.writeFile(cmdPath, `@echo off\r\n"%~dp0\\${name}.mjs" %*\r\n`, "utf8");
        return cmdPath;
      }
      const shPath = path.join(tmp, `${name}.sh`);
      await fs.writeFile(shPath, shBody, { mode: 0o755 });
      return shPath;
    };

    const redoclyJsonShim = await writeShim(
      "redocly-json",
      '#!/bin/sh\nprintf \'{"problems":[{"severity":"error","ruleId":"no-unused","message":"unused schema"},{"severity":"warn","ruleId":"info-license","message":"missing license"}]}\'\nexit 1\n',
      'process.stdout.write(JSON.stringify({ problems: [{ severity: "error", ruleId: "no-unused", message: "unused schema" }, { severity: "warn", ruleId: "info-license", message: "missing license" }] })); process.exit(1);\n',
    );
    const redoclyStderrShim = await writeShim(
      "redocly-stderr",
      "#!/bin/sh\necho 'fatal parser failure' >&2\nexit 2\n",
      'process.stderr.write("fatal parser failure\\n"); process.exit(2);\n',
    );
    const prismShim = await writeShim(
      "prism-shim",
      '#!/bin/sh\necho "prism-args:$*"\nexit 0\n',
      'process.stdout.write(`prism-args:${process.argv.slice(2).join(" ")}\\n`); process.exit(0);\n',
    );
    const stShim = await writeShim(
      "st-shim",
      '#!/bin/sh\necho "st-args:$*"\nexit 0\n',
      'process.stdout.write(`st-args:${process.argv.slice(2).join(" ")}\\n`); process.exit(0);\n',
    );

    const prevRedocly = process.env.APIFORGE_REDOCLY_BIN;
    process.env.APIFORGE_REDOCLY_BIN = path.join(tmp, "missing-redocly");
    try {
      const autoRun = await runCapture([
        "lint",
        "--workdir",
        tmp,
        "--input",
        specFile,
        "--json",
      ]);
      expect(autoRun.code).toBe(0);
      expect(autoRun.json.data.engine).toBe("builtin");
      expect(autoRun.json.data.degraded).toBe("builtin-lint");
      expect(autoRun.json.data.valid).toBe(true);
      expect(autoRun.json.data.endpointCount).toBe(1);

      const strictRun = await runCapture([
        "lint",
        "--workdir",
        tmp,
        "--input",
        specFile,
        "--strict",
        "--json",
      ]);
      expect(strictRun.code).toBe(5);
      expect(strictRun.json.error.code).toBe("DEPENDENCY_MISSING");

      const redoclyRun = await runCapture([
        "lint",
        "--workdir",
        tmp,
        "--input",
        specFile,
        "--engine",
        "redocly",
        "--json",
      ]);
      expect(redoclyRun.code).toBe(5);
      expect(redoclyRun.json.error.code).toBe("DEPENDENCY_MISSING");
    } finally {
      if (prevRedocly === undefined) delete process.env.APIFORGE_REDOCLY_BIN;
      else process.env.APIFORGE_REDOCLY_BIN = prevRedocly;
    }
  });

  it("returns exit code 5 (DEPENDENCY_MISSING) when prism or schemathesis is explicitly requested but missing", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-c17-deps-"));
    tempDirs.push(tmp);
    const specFile = path.join(tmp, "openapi.json");
    await fs.writeFile(specFile, JSON.stringify(SAMPLE_SPEC), "utf8");

    const prevPrism = process.env.APIFORGE_PRISM_BIN;
    const prevSt = process.env.APIFORGE_SCHEMATHESIS_BIN;
    process.env.APIFORGE_PRISM_BIN = path.join(tmp, "missing-prism");
    process.env.APIFORGE_SCHEMATHESIS_BIN = path.join(tmp, "missing-schemathesis");
    try {
      const prismRun = await runCapture([
        "gen-mock",
        "--workdir",
        tmp,
        "--input",
        specFile,
        "--engine",
        "prism",
        "--json",
      ]);
      expect(prismRun.code).toBe(5);
      expect(prismRun.json.error.code).toBe("DEPENDENCY_MISSING");

      const stRun = await runCapture([
        "gen-eval",
        "--workdir",
        tmp,
        "--input",
        specFile,
        "--output",
        path.join(tmp, "eval-out"),
        "--target",
        "live",
        "--base-url",
        "http://127.0.0.1:4000",
        "--engine",
        "schemathesis",
        "--json",
      ]);
      expect(stRun.code).toBe(5);
      expect(stRun.json.error.code).toBe("DEPENDENCY_MISSING");
    } finally {
      if (prevPrism === undefined) delete process.env.APIFORGE_PRISM_BIN;
      else process.env.APIFORGE_PRISM_BIN = prevPrism;
      if (prevSt === undefined) delete process.env.APIFORGE_SCHEMATHESIS_BIN;
      else process.env.APIFORGE_SCHEMATHESIS_BIN = prevSt;
    }
  });

  it("validates builtin OpenAPI lint error & warning branches directly", () => {
    const badSpec = {
      openapi: "3.0.3",
      info: { title: " ", version: "" },
      paths: {
        "/a": {
          get: { operationId: "dupOp", responses: {} },
          post: { operationId: "dupOp", responses: { "200": { description: "OK" } } },
        },
        "/b": {
          delete: { responses: { "204": { description: "No Content" } } },
        },
      },
    } as unknown as ApiSpecIR;

    const res = runBuiltinOpenApiLint(badSpec);
    expect(res.valid).toBe(false);
    expect(res.endpointCount).toBe(3);
    expect(res.errors).toEqual(
      expect.arrayContaining([
        "info.title must not be empty",
        "info.version must not be empty",
        expect.stringContaining("Duplicate operationId 'dupOp'"),
      ]),
    );
    expect(res.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("missing responses definition"),
        expect.stringContaining("missing operationId"),
      ]),
    );
  });

  it("parses redocly JSON problems, non-JSON stderr fallback, prism args, and schemathesis pass/fail via shim binaries", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-c17-shim-"));
    tempDirs.push(tmp);
    const specFile = path.join(tmp, "openapi.json");
    await fs.writeFile(specFile, JSON.stringify(SAMPLE_SPEC), "utf8");

    const redoclyJsonShim = path.join(tmp, "redocly-json.sh");
    await fs.writeFile(
      redoclyJsonShim,
      '#!/bin/sh\nprintf \'{"problems":[{"severity":"error","ruleId":"no-unused","message":"unused schema"},{"severity":"warn","ruleId":"info-license","message":"missing license"}]}\'\nexit 1\n',
      { mode: 0o755 },
    );
    const redoclyStderrShim = path.join(tmp, "redocly-stderr.sh");
    await fs.writeFile(
      redoclyStderrShim,
      "#!/bin/sh\necho 'fatal parser failure' >&2\nexit 2\n",
      { mode: 0o755 },
    );
    const prismShim = path.join(tmp, "prism-shim.sh");
    await fs.writeFile(
      prismShim,
      '#!/bin/sh\necho "prism-args:$*"\nexit 0\n',
      { mode: 0o755 },
    );
    const stShim = path.join(tmp, "st-shim.sh");
    await fs.writeFile(
      stShim,
      '#!/bin/sh\necho "st-args:$*"\nexit 0\n',
      { mode: 0o755 },
    );

    const prevRedocly = process.env.APIFORGE_REDOCLY_BIN;
    const prevPrism = process.env.APIFORGE_PRISM_BIN;
    const prevSt = process.env.APIFORGE_SCHEMATHESIS_BIN;
    try {
      process.env.APIFORGE_REDOCLY_BIN = redoclyJsonShim;
      const lintJsonRes = await runRedoclyLint({
        inputPath: specFile,
        workdir: tmp,
        engine: "redocly",
      });
      expect(lintJsonRes.engine).toBe("redocly");
      expect(lintJsonRes.valid).toBe(false);
      expect(lintJsonRes.errors).toEqual(["no-unused: unused schema"]);
      expect(lintJsonRes.warnings).toEqual(["info-license: missing license"]);

      process.env.APIFORGE_REDOCLY_BIN = redoclyStderrShim;
      const lintStderrRes = await runRedoclyLint({
        inputPath: specFile,
        workdir: tmp,
        engine: "redocly",
      });
      expect(lintStderrRes.valid).toBe(false);
      expect(lintStderrRes.errors).toEqual(["fatal parser failure"]);

      process.env.APIFORGE_PRISM_BIN = prismShim;
      const prismRes = await runPrismMock({
        inputPath: specFile,
        workdir: tmp,
        host: "127.0.0.1",
        port: 4123,
      });
      expect(prismRes.exitCode).toBe(0);
      expect(prismRes.args).toEqual(["mock", "-h", "127.0.0.1", "-p", "4123", specFile]);
      expect(prismRes.stdout).toContain("prism-args:mock -h 127.0.0.1 -p 4123");

      process.env.APIFORGE_SCHEMATHESIS_BIN = stShim;
      const stRes = await runSchemathesisEval({
        inputPath: specFile,
        baseUrl: "http://127.0.0.1:4123",
        workdir: tmp,
      });
      expect(stRes.passed).toBe(true);
      expect(stRes.stdout).toContain("--url http://127.0.0.1:4123");
    } finally {
      if (prevRedocly === undefined) delete process.env.APIFORGE_REDOCLY_BIN;
      else process.env.APIFORGE_REDOCLY_BIN = prevRedocly;
      if (prevPrism === undefined) delete process.env.APIFORGE_PRISM_BIN;
      else process.env.APIFORGE_PRISM_BIN = prevPrism;
      if (prevSt === undefined) delete process.env.APIFORGE_SCHEMATHESIS_BIN;
      else process.env.APIFORGE_SCHEMATHESIS_BIN = prevSt;
    }
  });

  it("enforces workdir containment and rejects leading-dash or non-http arguments in upstream adapters", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-c17-guard-"));
    tempDirs.push(tmp);
    const specFile = path.join(tmp, "openapi.json");
    await fs.writeFile(specFile, JSON.stringify(SAMPLE_SPEC), "utf8");

    await expect(
      runRedoclyLint({
        inputPath: "/etc/passwd",
        workdir: tmp,
        engine: "builtin",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    await expect(
      runPrismMock({
        inputPath: specFile,
        workdir: tmp,
        host: "--evil-flag",
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });

    await expect(
      runSchemathesisEval({
        inputPath: specFile,
        baseUrl: "file:///etc/passwd",
        workdir: tmp,
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("ships a valid workflow_dispatch GitHub Pages workflow for fusion preview.html", async () => {
    const wfPath = path.join(REPO_ROOT, ".github/workflows/publish-fusion-docs.yml");
    const raw = await fs.readFile(wfPath, "utf8");
    const parsed = parseYaml(raw) as {
      name?: string;
      on?: Record<string, unknown>;
      jobs?: Record<string, unknown>;
    };
    expect(parsed.name).toContain("Fusion");
    expect(parsed.on?.workflow_dispatch).toBeDefined();
    expect(raw).toContain("--renderer");
    expect(raw).toContain("scalar");
    expect(raw).toContain("actions/deploy-pages");
  });
});
