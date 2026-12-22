import fs from "node:fs/promises";
import path from "node:path";
import type { NdjsonRecord } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import type {
  CommandContext,
  CommandDefinition,
  CommandDispatcher,
} from "../../dispatcher/command-dispatcher.js";
import { fuseDocAndCodeSpecs } from "../../ingestion/code-intel/openapi-fusion-engine.js";
import {
  DEFAULT_PREVIEW_SERVE_PORT,
  DefaultMockGenStrategy,
  buildFusionPreviewHtml,
  loadApiSpecFile,
  startLocalMockServer,
  type PreviewCategoryMap,
  type PreviewRenderer,
} from "../../verification/index.js";
import { parseFlags, parseIntFlag, waitForShutdownSignal } from "./arg-utils.js";

export const previewCommand: CommandDefinition<Record<string, unknown>> = {
  name: "preview",
  description:
    "Generate self-contained zero-CDN offline preview.html (Scalar + interactive SVG CallGraph/Drift fusion or basic) and optionally serve locally",
  implemented: true,
  mutatingOrIo: true,
  wave: "Wave 3 (C15)",
  handler: async (ctx: CommandContext) => {
    const f = parseFlags(
      ctx.argv,
      {
        value: [
          "--input",
          "--code-spec",
          "--output",
          "--category",
          "--lang",
          "--port",
          "--renderer",
          "--mindmap",
          "--eval-summary",
        ],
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
    const rendererRaw = f.values.get("--renderer") ?? "scalar";
    if (rendererRaw !== "scalar" && rendererRaw !== "basic") {
      throw new WireError(
        "INVALID_ARGUMENT",
        `Invalid --renderer '${rendererRaw}'. Expected scalar or basic`,
      );
    }
    const renderer: PreviewRenderer = rendererRaw;

    const port =
      parseIntFlag(f.values.get("--port"), "--port", { min: 0, max: 65535 }) ??
      DEFAULT_PREVIEW_SERVE_PORT;
    const safeInput = ctx.assertPathWithinWorkdir(input);
    const inputSpec = await loadApiSpecFile(safeInput);

    const codeSpecRaw = f.values.get("--code-spec");
    const spec = codeSpecRaw
      ? fuseDocAndCodeSpecs(inputSpec, await loadApiSpecFile(ctx.assertPathWithinWorkdir(codeSpecRaw)))
      : inputSpec;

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

    let mindmap: unknown;
    const mindmapRaw = f.values.get("--mindmap");
    if (mindmapRaw) {
      const safeMindmap = ctx.assertPathWithinWorkdir(mindmapRaw);
      try {
        mindmap = JSON.parse(await fs.readFile(safeMindmap, "utf8")) as unknown;
      } catch (err) {
        throw new WireError(
          "INVALID_INPUT",
          `Invalid --mindmap JSON '${mindmapRaw}': ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    let evalSummary: unknown;
    const evalRaw = f.values.get("--eval-summary");
    if (evalRaw) {
      const safeEval = ctx.assertPathWithinWorkdir(evalRaw);
      try {
        evalSummary = JSON.parse(await fs.readFile(safeEval, "utf8")) as unknown;
      } catch (err) {
        throw new WireError(
          "INVALID_INPUT",
          `Invalid --eval-summary JSON '${evalRaw}': ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const bundle = await new DefaultMockGenStrategy().generate(spec);
    const preview = buildFusionPreviewHtml(spec, bundle, {
      lang: langRaw,
      renderer,
      ...(category ? { category } : {}),
      ...(mindmap !== undefined ? { mindmap } : {}),
      ...(evalSummary !== undefined ? { evalSummary } : {}),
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
      try {
        await waitForShutdownSignal();
      } finally {
        await server.close();
      }
    }

    const payload: Record<string, unknown> = {
      apiTitle: bundle.apiTitle,
      apiVersion: bundle.apiVersion,
      lang: langRaw,
      renderer: preview.renderer,
      ...(codeSpecRaw ? { fused: true } : {}),
      ...(preview.degraded ? { degraded: preview.degraded } : {}),
      driftSummary: preview.driftSummary,
      hasMindmap: preview.hasMindmap,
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
        `Preview generated for ${String(d.apiTitle)} (${String(d.renderer)}): groups=${String(d.groupCount)}, endpoints=${String(d.endpointCount)}, files=${(d.writtenFiles as string[]).join(", ") || "stdout"}`,
      ndjsonRenderer: (d): readonly NdjsonRecord[] => [
        {
          type: "summary",
          payload: {
            apiTitle: d.apiTitle,
            renderer: d.renderer,
            ...(d.degraded ? { degraded: d.degraded } : {}),
            groupCount: d.groupCount,
            endpointCount: d.endpointCount,
            writtenFiles: d.writtenFiles,
          },
        },
      ],
    };
  },
};

export function registerPreviewCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(previewCommand);
}
