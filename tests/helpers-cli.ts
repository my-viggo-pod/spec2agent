import { runCli } from "../src/cli/main.js";

/** 内存 stdout/stderr 捕获 + 运行 CLI 的测试辅助 */
export async function runCapture(argv: string[]): Promise<{
  code: number;
  stdout: string;
  stderr: string;
  json: Record<string, any>;
}> {
  let stdout = "";
  let stderr = "";
  const code = await runCli(argv, {
    stdout: { write: (c: string | Uint8Array) => ((stdout += String(c)), true) },
    stderr: { write: (c: string | Uint8Array) => ((stderr += String(c)), true) },
  });
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(stdout || stderr);
  } catch {
    json = {};
  }
  return { code, stdout, stderr, json };
}
