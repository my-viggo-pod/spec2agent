import fs from "node:fs/promises";
import path from "node:path";
import type { ParserStrategy, ParserStrategyOutput, ParseRequest } from "../types.js";
import { buildDocumentFromMarkdown, sha256OfFile } from "./shared.js";

/**
 * 通用 XML 原生解析器：保留原文为结构化代码块（零子进程）
 */
export class NativeXmlParserStrategy implements ParserStrategy {
  public readonly id = "native-xml";
  public readonly supportedFormats = ["xml"] as const;
  public readonly priority = 10;

  public canHandle(_p: string, f: string): boolean {
    return f === "xml";
  }

  public async parse(req: ParseRequest): Promise<ParserStrategyOutput> {
    const t0 = Date.now();
    const raw = await fs.readFile(req.inputPath, "utf8");
    const markdown = `# ${path.basename(req.inputPath)}\n\n\`\`\`xml\n${raw.trimEnd()}\n\`\`\`\n`;
    const document = buildDocumentFromMarkdown({
      inputPath: req.inputPath,
      format: "xml",
      markdown,
      producer: `spec2agent/${this.id}`,
      contentHash: await sha256OfFile(req.inputPath),
      classification: "structured",
    });
    return {
      document,
      markdown,
      spans: [
        { stage: "classify", durationMs: 0, detail: { format: "xml" } },
        { stage: "extract", durationMs: Date.now() - t0 },
        { stage: "ocr", durationMs: 0, detail: { skipped: true } },
        { stage: "structure", durationMs: 0, detail: { sections: document.sections.length } },
      ],
    };
  }
}
