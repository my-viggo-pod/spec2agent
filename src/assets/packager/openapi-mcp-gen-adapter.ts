import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { WireError } from "../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import { SubprocessRunner } from "../../runtime/subprocess-runner.js";

export interface OpenApiMcpGenRequest {
  readonly inputPath: string;
  readonly outputDir: string;
  readonly workdir: string;
  readonly serverName: string;
  readonly baseUrl?: string;
  readonly transport?: "stdio" | "streamable-http";
  readonly command?: string;
  readonly timeoutMs?: number;
}
export interface OpenApiMcpGenResult {
  readonly generator: "openapi-mcp-generator";
  readonly outputDir: string;
  readonly serverName: string;
  readonly transport: "stdio" | "streamable-http";
  readonly generatedFiles: readonly string[];
  readonly durationMs: number;
}
function resolveBinaryOnPath(binary: string): string | null {
  if (binary.includes(path.sep)) {
    return fsSync.existsSync(binary) ? binary : null;
  }
  const localBin = path.resolve(process.cwd(), "node_modules/.bin", binary);
  if (fsSync.existsSync(localBin)) return localBin;
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binary);
    if (fsSync.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * 薄胶水适配器：委托上游 harsha-iiiv/openapi-mcp-generator v5 生成基于 MCP SDK v2 的可执行 TS MCP Server
 * 缺失二进制时返回退出码 5（DEPENDENCY_MISSING），绝不静默跳过
 */
export async function runOpenApiMcpGenerator(
  req: OpenApiMcpGenRequest,
  runner: SubprocessRunner = new SubprocessRunner(),
): Promise<OpenApiMcpGenResult> {
  const safeInput = assertWithinWorkdir(req.workdir, req.inputPath);
  const safeOutput = assertWithinWorkdir(req.workdir, req.outputDir);
  const binName = req.command?.trim() || process.env.APIFORGE_OPENAPI_MCP_GEN_BIN?.trim() || "openapi-mcp-generator";
  const resolvedBin = resolveBinaryOnPath(binName);
  if (!resolvedBin) {
    throw new WireError(
      "DEPENDENCY_MISSING",
      `Upstream generator '${binName}' not found on PATH`,
      { hint: "Install with: npm install -g openapi-mcp-generator@^5.0.0 (or use --mcp-generator builtin)" },
    );
  }

  await fs.mkdir(safeOutput, { recursive: true });
  const transport = req.transport ?? "stdio";
  const args = [
    "--input",
    safeInput,
    "--output",
    safeOutput,
    "--server-name",
    req.serverName,
    "--transport",
    transport,
    "--force",
    ...(req.baseUrl ? ["--base-url", req.baseUrl] : []),
  ];

  const res = await runner.run({
    command: resolvedBin,
    args,
    workdir: req.workdir,
    cwd: safeOutput,
    timeoutMs: req.timeoutMs ?? 60_000,
  });

  if (res.exitCode !== 0) {
    throw new WireError(
      "INTERNAL_ERROR",
      `openapi-mcp-generator exited with code ${res.exitCode}: ${(res.stderr || res.stdout).slice(0, 400)}`,
    );
  }
  const entries = await fs.readdir(safeOutput).catch(() => [] as string[]);
  return {
    generator: "openapi-mcp-generator",
    outputDir: safeOutput,
    serverName: req.serverName,
    transport,
    generatedFiles: entries.sort(),
    durationMs: res.durationMs,
  };
}
