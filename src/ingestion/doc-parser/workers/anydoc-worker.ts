import { toMarkdown } from "@firecrawl/anydoc";

/**
 * anydoc 本地子进程隔离 Worker：
 * 仅允许离线本地格式转换，严禁启用 ocr: "hosted" 或读取任何云 OCR 环境变量
 */
async function main(): Promise<void> {
  const inputPath = process.argv[2];
  if (!inputPath) {
    process.stderr.write("Usage: anydoc-worker <inputPath>\n");
    process.exit(2);
  }

  const markdown = await toMarkdown(inputPath);
  process.stdout.write(JSON.stringify({ markdown }));
}

main().catch((err) => {
  process.stderr.write(
    err instanceof Error ? `${err.name}: ${err.message}\n` : `${String(err)}\n`,
  );
  process.exit(1);
});
