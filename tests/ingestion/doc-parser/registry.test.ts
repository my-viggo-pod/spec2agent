import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ParserEngineRegistry,
  detectDocumentFormat,
} from "../../../src/ingestion/doc-parser/registry.js";
import type { ParserStrategy } from "../../../src/ingestion/doc-parser/types.js";
import { NativeCsvBuiltinParserStrategy } from "../../../src/ingestion/doc-parser/parsers/native-csv-parser.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("ParserEngineRegistry", () => {
  it("resolves preferred -> type-default -> builtin fallback chain", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-reg-"));
    tempDirs.push(tmpDir);
    const csvPath = path.join(tmpDir, "endpoints.csv");
    await fs.writeFile(csvPath, "method,path\nGET,/users\n", "utf8");

    const registry = new ParserEngineRegistry();
    const disabledPreferred: ParserStrategy = {
      id: "preferred-disabled",
      supportedFormats: ["csv"],
      canHandle: () => false,
      parse: async () => {
        throw new Error("should not be called");
      },
    };
    const failingDefault: ParserStrategy = {
      id: "type-default-skipped",
      supportedFormats: ["csv"],
      canHandle: () => false,
      parse: async () => {
        throw new Error("should not be called");
      },
    };
    const builtin = new NativeCsvBuiltinParserStrategy();

    registry.register(disabledPreferred);
    registry.register(failingDefault, { role: "type-default" });
    registry.register(builtin, { role: "builtin" });
    registry.setPreferEngine("csv", "preferred-disabled");

    const resolved = registry.resolve(csvPath, "csv");
    expect(resolved.id).toBe("builtin-csv");

    const parsed = await resolved.parse({
      inputPath: csvPath,
      workdir: tmpDir,
      detectedFormat: "csv",
      ocrMode: "off",
    });
    expect(parsed.document.sourceFormat).toBe("csv");
    expect(parsed.markdown).toContain("| GET | /users |");
  });

  it("rejects unsupported extension with UNSUPPORTED_FORMAT (exit 3)", () => {
    expect(() => detectDocumentFormat("/tmp/archive.unknown")).toThrowError(
      /Unsupported document format/,
    );
  });

  it("detects %PDF- magic header even when extension is omitted", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-magic-"));
    tempDirs.push(tmpDir);
    const noExt = path.join(tmpDir, "raw_blob");
    await fs.writeFile(noExt, "%PDF-1.4\n%%EOF\n", "utf8");

    expect(detectDocumentFormat(noExt)).toBe("pdf");
  });
});
