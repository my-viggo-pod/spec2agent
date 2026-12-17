import fs from "node:fs/promises";
import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import { DefaultMockGenStrategy } from "../../verification/mock-generator.js";
import { startLocalMockServer } from "../../verification/mock-server.js";
import { buildOfflinePreviewHtml } from "../../verification/preview-builder.js";
import { loadApiSpecFile } from "../../verification/schema-resolver.js";
import { DEFAULT_PREVIEW_SERVE_PORT, type PreviewCategoryMap } from "../../verification/types.js";
import { parseFlags, parseIntFlag } from "./arg-utils.js";

async function waitForShutdownSignal(): Promise<void> {
  await new Promise<void>((resolve) => {
    const onStop = () => {
      process.off("SIGINT", onStop);
      process.off("SIGTERM", onStop);
      resolve();
    };
    process.on("SIGINT", onStop);
    process.on("SIGTERM", onStop);
  });
}

export const previewCommand: CommandDefinition<Record<string, unknown>> = {
  name: "preview",
  description: "Generate self-contained offline preview.html and optionally serve locally",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 2 (C12)",
  handler: async (ctx: CommandContext) => {
    const f = parseFlags(
      ctx.argv,
      {
        value: ["--input", "--output", "--category", "--lang", "--port"],
        bool: ["--serve"],
      },
      "preview",
    );
    const input = f.values.get("--input");
    if (!input) throw new WireError("INVALID_ARGUMENT", "Missing required --input <openapi>");
    const langRaw = f.values.get("--lang") ?? "zh";
    if (langRaw !== "zh" && langRaw !== "en") {
      throw new WireError("INVALID_ARGUMENT", `Invalid --lang '${langRaw}'. Expected zh or en`);
    }
    const port =
      parseIntFlag(f.values.get("--port"), "--port", { min: 0, max: 65535 }) ??
      DEFAULT_PREVIEW_SERVE_PORT;
    const safeInput = ctx.assertPathWithinWorkdir(input);
    const spec = await loadApiSpecFile(safeInput);

    let category: PreviewCategoryMap | undefined;
    const catRaw = f.values.get("--category");
    if (catRaw) {
      const safeCat = ctx.assertPathWithinWorkdir(catRaw);
      try {
        const parsedCat = JSON.parse(await fs.readFile(safeCat, "utf8")) as unknown;
        if (!parsedCat || typeof parsedCat !== "object" || Array.isArray(parsedCat)) {
          throw new Error("Root JSON value must be an object");
        }
        const rec = parsedCat as Record<string, unknown>;
        if (
          rec.groups !== undefined &&
          (!rec.groups || typeof rec.groups !== "object" || Array.isArray(rec.groups))
        ) {
          throw new Error("'groups' must be an object");
        }
        if (rec.groups && typeof rec.groups === "object") {
          for (const [k, v] of Object.entries(rec.groups as Record<string, unknown>)) {
            if (!v || typeof v !== "object" || Array.isArray(v)) {
              throw new Error(`groups['${k}'] must be an object`);
            }
          }
        }
        if (
          rec.mapping !== undefined &&
          (!rec.mapping || typeof rec.mapping !== "object" || Array.isArray(rec.mapping))
        ) {
          throw new Error("'mapping' must be an object");
        }
        category = parsedCat as PreviewCategoryMap;
      } catch (err) {
        throw new WireError(
          "INVALID_INPUT",
          `Invalid --category JSON '${catRaw}': ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const bundle = await new DefaultMockGenStrategy().generate(spec);
    const preview = buildOfflinePreviewHtml(bundle, {
      lang: langRaw,
      ...(category ? { category } : {}),
      defaultBaseUrl: `http://127.0.0.1:${port}`,
    });

    const writtenFiles: string[] = [];
    const outDirRaw = f.values.get("--output");
    if (outDirRaw) {
      const safeOutDir = ctx.assertPathWithinWorkdir(outDirRaw);
      await fs.mkdir(safeOutDir, { recursive: true });
      const htmlPath = path.join(safeOutDir, "preview.html");
      await fs.writeFile(htmlPath, preview.html, "utf8");
      writtenFiles.push(htmlPath);
    }

    let servedUrl: string | undefined;
    if (f.bools.has("--serve")) {
      const server = await startLocalMockServer({
        bundle,
        port,
        previewHtml: preview.html,
      });
      servedUrl = server.url;
      await waitForShutdownSignal();
      await server.close();
    }

    const payload: Record<string, unknown> = {
      apiTitle: bundle.apiTitle,
      apiVersion: bundle.apiVersion,
      lang: langRaw,
      groupCount: preview.groupCount,
      endpointCount: preview.endpointCount,
      groups: preview.groups,
      assertionsPassed: preview.assertionsPassed,
      contentHash: preview.contentHash,
      writtenFiles,
      ...(servedUrl ? { servedUrl } : {}),
      ...(writtenFiles.length === 0 ? { html: preview.html } : {}),
    };

    return {
      data: payload,
      textRenderer: (d) =>
        `Preview generated for ${String(d.apiTitle)}: groups=${String(d.groupCount)}, endpoints=${String(d.endpointCount)}, files=${(d.writtenFiles as string[]).join(", ") || "stdout"}`,
      ndjsonRenderer: (d): readonly NdjsonRecord[] => [
        { type: "summary", payload: { apiTitle: d.apiTitle, groupCount: d.groupCount, endpointCount: d.endpointCount, writtenFiles: d.writtenFiles } },
      ],
    };
  },
};

export function registerPreviewCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(previewCommand);
}
