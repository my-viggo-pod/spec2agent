import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { hasSpecRepo } from "../helpers-spec.js";
import YAML from "yaml";
import { runCli } from "../../src/cli/main.js";
import { runPackagePipeline } from "../../src/assets/packager/package-pipeline.js";
import type { SkillTemplateStrategy } from "../../src/assets/packager/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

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

describe("TC-04 Skill/MCP Auto-Packager & Spec-Code Parity", () => {
  it("packages target OpenAPI into SKILL.md, mcp-server.json, and skills-batch.json offline (E2E read-code -> package)", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc04-"));
    tempDirs.push(tmpDir);

    const srcFile = path.join(tmpDir, "payments.ts");
    await fs.writeFile(
      srcFile,
      [
        "export interface ChargeInput { amount: number; currency: string; }",
        "/**",
        " * Charge customer card.",
        " * @param input Payment payload",
        " */",
        "export function createCharge(input: ChargeInput): { id: string } {",
        "  return { id: 'ch_1' };",
        "}",
        "const router: any = { post: () => {} };",
        "router.post('/v1/charges', createCharge);",
      ].join("\n"),
      "utf8",
    );

    const codeOutDir = path.join(tmpDir, "code-out");
    const memCode = createMemoryStreams();
    expect(
      await runCli(
        [
          "read-code",
          "--workdir",
          tmpDir,
          "--entry",
          srcFile,
          "--out-dir",
          codeOutDir,
          "--json",
        ],
        memCode.streams,
      ),
    ).toBe(0);

    // 1. 全量生成三件套（SKILL.md + mcp-server.json + skills-batch.json）
    const pkgOutDir = path.join(tmpDir, "assets-full");
    const memPkg = createMemoryStreams();
    expect(
      await runCli(
        [
          "package",
          "--workdir",
          tmpDir,
          "--input",
          path.join(codeOutDir, "openapi.json"),
          "--name",
          "payments-service",
          "--base-url",
          "http://127.0.0.1:8080",
          "--output",
          pkgOutDir,
          "--json",
        ],
        memPkg.streams,
      ),
    ).toBe(0);
    expect(memPkg.getStderr()).toBe("");
    const envPkg = JSON.parse(memPkg.getStdout());
    expect(envPkg.data.slug).toBe("payments-service");
    expect(envPkg.data.artifacts).toHaveLength(3);

    const skillMd = await fs.readFile(path.join(pkgOutDir, "SKILL.md"), "utf8");
    const fmMatch = /^---\n([\s\S]+?)\n---\n/.exec(skillMd);
    expect(fmMatch).not.toBeNull();
    const frontmatter = YAML.parse(fmMatch![1]!) as { name: string; description: string };
    expect(frontmatter.name).toBe("payments-service");
    expect(frontmatter.description).toContain("Code Intelligence API");
    expect(skillMd).toContain("POST /v1/charges");

    const mcpJson = JSON.parse(
      await fs.readFile(path.join(pkgOutDir, "mcp-server.json"), "utf8"),
    );
    expect(mcpJson.serverMode).toBe("spec-only");
    expect(mcpJson.runtimeNote).toContain("openapi-mcp-generator");
    expect(mcpJson.mcpServers).toEqual({});
    expect(mcpJson.tools[0].http.method).toBe("POST");
    expect(mcpJson.tools[0].http.path).toBe("/v1/charges");

    const batchJson = JSON.parse(
      await fs.readFile(path.join(pkgOutDir, "skills-batch.json"), "utf8"),
    );
    expect(batchJson.items[0].clients).toContain("claude");
    expect(batchJson.items[0].toolCount).toBe(1);

    // 2. --skill 仅产出 SKILL.md
    const skillOnlyDir = path.join(tmpDir, "skill-only");
    const resSkillOnly = await runPackagePipeline({
      inputPath: path.join(codeOutDir, "openapi.json"),
      workdir: tmpDir,
      outputDir: skillOnlyDir,
      emitSkill: true,
      emitMcp: false,
    });
    expect(resSkillOnly.artifacts.map((a) => a.kind)).toEqual(["skill"]);

    // 3. 验证自定义 SkillTemplateStrategy 可替换
    const customStrategy: SkillTemplateStrategy = {
      id: "custom-org-skill",
      renderSkillMarkdown: (ctx) => `---\nname: ${ctx.slug}\ndescription: custom\n---\n# Custom ${ctx.title}\n`,
    };
    const customDir = path.join(tmpDir, "custom-skill");
    const resCustom = await runPackagePipeline({
      inputPath: path.join(codeOutDir, "openapi.json"),
      workdir: tmpDir,
      outputDir: customDir,
      emitSkill: true,
      emitMcp: false,
      strategy: customStrategy,
    });
    expect(resCustom.strategyId).toBe("custom-org-skill");
    expect(await fs.readFile(path.join(customDir, "SKILL.md"), "utf8")).toContain(
      "# Custom ",
    );
  });

  it("rejects invalid OpenAPI specs with exit 2 and blocks workdir escapes with exit 8", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc04-err-"));
    tempDirs.push(tmpDir);
    const badFile = path.join(tmpDir, "bad.json");
    await fs.writeFile(badFile, JSON.stringify({ notOpenApi: true }), "utf8");

    const memBad = createMemoryStreams();
    expect(
      await runCli(
        ["package", "--workdir", tmpDir, "--input", badFile, "--json"],
        memBad.streams,
      ),
    ).toBe(2);
    expect(memBad.getStdout()).toBe("");
    expect(JSON.parse(memBad.getStderr()).error.code).toBe("INVALID_INPUT");

    const memEsc = createMemoryStreams();
    expect(
      await runCli(
        ["package", "--workdir", tmpDir, "--input", "/etc/passwd", "--json"],
        memEsc.streams,
      ),
    ).toBe(8);
    expect(JSON.parse(memEsc.getStderr()).error.code).toBe("PERMISSION_DENIED");
  });

  it.skipIf(!hasSpecRepo())("matches assets/skill-mcp-packager spec (Spec-Code Parity)", async () => {
    const specRoot =
      process.env.SPEC2AGENT_SPEC_ROOT ?? path.resolve(REPO_ROOT, "../api-forge-spec");
    const active = path.join(
      specRoot,
      "openspec/changes/add-skill-mcp-packager/specs/assets/skill-mcp-packager/spec.md",
    );
    const main = path.join(
      specRoot,
      "openspec/specs/assets/skill-mcp-packager/spec.md",
    );
    const specText = await fs.readFile(fsSync.existsSync(main) ? main : active, "utf8");
    expect(specText).toContain("SkillTemplateStrategy");
    expect(specText).toContain("SKILL.md");
    expect(specText).toContain("mcp-server.json");
    expect(specText).toContain("skills-batch.json");
    expect(specText).toContain("64");
  });
});
