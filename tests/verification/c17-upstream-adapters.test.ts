import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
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
