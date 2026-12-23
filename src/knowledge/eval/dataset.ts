import fs from "node:fs";
import { z } from "zod";
import { WireError } from "../../core/exit-codes.js";
import type { QaRecord } from "./types.js";

const LineSchema = z.object({
  question: z.string().min(1),
  expected: z
    .object({
      chunkIds: z.array(z.string()).optional(),
      sources: z.array(z.string()).optional(),
      evidence: z.array(z.string().min(1)).optional(),
    })
    .strict(),
});

/**
 * 解析 QA JSONL：每行 { question, expected: { chunkIds?, sources?, evidence? } }
 */
export function parseQaDataset(text: string, label = "dataset"): QaRecord[] {
  const records: QaRecord[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, idx) => {
    if (line.trim().length === 0) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new WireError("INVALID_INPUT", `${label} line ${idx + 1} is not valid JSON`);
    }
    const parsed = LineSchema.safeParse(raw);
    if (!parsed.success) {
      throw new WireError(
        "INVALID_INPUT",
        `${label} line ${idx + 1} invalid: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`,
      );
    }
    const e = parsed.data.expected;
    const expected = {
      chunkIds: e.chunkIds ?? [],
      sources: e.sources ?? [],
      evidence: e.evidence ?? [],
    };
    if (expected.chunkIds.length + expected.sources.length + expected.evidence.length === 0) {
      throw new WireError("INVALID_INPUT", `${label} line ${idx + 1} has empty expected`);
    }
    records.push({ question: parsed.data.question, expected });
  });
  if (records.length === 0) {
    throw new WireError("INVALID_INPUT", `${label} contains no QA records`);
  }
  return records;
}

export function loadQaDataset(absPath: string): QaRecord[] {
  let text: string;
  try {
    text = fs.readFileSync(absPath, "utf8");
  } catch (err) {
    throw new WireError(
      "INVALID_INPUT",
      `Cannot read dataset '${absPath}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return parseQaDataset(text, absPath);
}
