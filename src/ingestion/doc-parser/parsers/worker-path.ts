import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WireError } from "../../../core/exit-codes.js";

export function resolveWorkerScript(name: string): string {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
  for (const base of ["src", "dist"]) {
    const candidate = path.join(root, base, "ingestion/doc-parser/workers", name);
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new WireError("PARSE_FAILED", `${name} not found in workspace`);
}
