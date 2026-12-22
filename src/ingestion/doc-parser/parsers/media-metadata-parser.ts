import fs from "node:fs/promises";
import path from "node:path";
import type { ParserStrategy, ParserStrategyOutput, ParseRequest } from "../types.js";
import { buildDocumentFromMarkdown, sha256OfFile } from "./shared.js";

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".bmp": "image/bmp", ".tif": "image/tiff", ".tiff": "image/tiff",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".flac": "audio/flac", ".ogg": "audio/ogg",
};

function imageSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length > 24 && buf.subarray(1, 4).toString("ascii") === "PNG") {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length > 10 && buf.subarray(0, 3).toString("ascii") === "GIF") {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if (buf.length > 26 && buf.subarray(0, 2).toString("ascii") === "BM") {
    return { width: Math.abs(buf.readInt32LE(18)), height: Math.abs(buf.readInt32LE(22)) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) { off += 1; continue; }
      const marker = buf[off + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
      }
      off += 2 + buf.readUInt16BE(off + 2);
    }
  }
  return null;
}

function wavInfo(buf: Buffer): { channels: number; sampleRate: number; durationSec: number } | null {
  if (buf.length < 44 || buf.subarray(0, 4).toString("ascii") !== "RIFF") return null;
  let off = 12;
  let channels = 0;
  let sampleRate = 0;
  let byteRate = 0;
  while (off + 8 <= buf.length) {
    const id = buf.subarray(off, off + 4).toString("ascii");
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") {
      if (off + 20 > buf.length) return null;
      channels = buf.readUInt16LE(off + 10);
      sampleRate = buf.readUInt32LE(off + 12);
      byteRate = buf.readUInt32LE(off + 16);
    } else if (id === "data" && byteRate > 0) {
      return { channels, sampleRate, durationSec: Math.round((size / byteRate) * 1000) / 1000 };
    }
    off += 8 + size + (size % 2);
  }
  return null;
}

/**
 * 图片/音频离线元数据解析器：不转录、不做云 OCR、不调用 LLM
 */
export class MediaMetadataParserStrategy implements ParserStrategy {
  public readonly id = "media-metadata";
  public readonly supportedFormats = ["image", "audio"] as const;
  public readonly priority = 20;

  public canHandle(_p: string, f: string): boolean {
    return f === "image" || f === "audio";
  }

  public async parse(req: ParseRequest): Promise<ParserStrategyOutput> {
    const t0 = Date.now();
    const buf = await fs.readFile(req.inputPath);
    const contentHash = await sha256OfFile(req.inputPath);
    const ext = path.extname(req.inputPath).toLowerCase();
    const lines = [
      `# ${path.basename(req.inputPath)}`,
      "",
      `- Type: ${req.detectedFormat}`,
      `- MIME: ${MIME[ext] ?? "application/octet-stream"}`,
      `- Size: ${buf.length} bytes`,
      `- SHA-256: ${contentHash}`,
    ];
    if (req.detectedFormat === "image") {
      const size = imageSize(buf);
      if (size) lines.push(`- Width: ${size.width}`, `- Height: ${size.height}`);
    } else {
      const wav = ext === ".wav" ? wavInfo(buf) : null;
      if (wav) {
        lines.push(`- Duration: ${wav.durationSec}s`, `- SampleRate: ${wav.sampleRate}`, `- Channels: ${wav.channels}`);
      }
    }
    lines.push("- Transcription: skipped (offline, no cloud)");
    const markdown = `${lines.join("\n")}\n`;
    const document = buildDocumentFromMarkdown({
      inputPath: req.inputPath,
      format: req.detectedFormat,
      markdown,
      producer: `spec2agent/${this.id}`,
      contentHash,
      classification: "unstructured",
    });
    return {
      document,
      markdown,
      spans: [
        { stage: "classify", durationMs: 0, detail: { format: req.detectedFormat } },
        { stage: "extract", durationMs: Date.now() - t0 },
        { stage: "ocr", durationMs: 0, detail: { skipped: true } },
        { stage: "structure", durationMs: 0, detail: { sections: document.sections.length } },
      ],
    };
  }
}
