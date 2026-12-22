import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { WireError } from "../../../core/exit-codes.js";
import {
  PLUGINS_ENABLED_DEFAULT,
  assertPluginsEnabled,
} from "../../../core/plugin-guard.js";
import { assertWithinWorkdir } from "../../../core/workdir-guard.js";
import { DocumentFormatSchema, type DocumentFormat } from "../../../ir/document-ir.js";
import type { ParserEngineRegistry } from "../registry.js";
import type { ParserStrategy } from "../types.js";

export { PLUGINS_ENABLED_DEFAULT, assertPluginsEnabled };

const ALLOWED_PLUGIN_ENTRY_EXTS = new Set([".mjs", ".js", ".cjs"]);

export const InputPluginManifestSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  version: z.string().min(1),
  kind: z.enum(["parser", "connector"]),
  description: z.string().optional(),
  extensions: z.array(z.string().regex(/^\.[a-z0-9_-]+$/i)).optional(),
  format: DocumentFormatSchema.optional(),
  entry: z.string().min(1),
});

export type InputPluginManifest = z.infer<typeof InputPluginManifestSchema>;

export interface LoadedInputPlugin {
  readonly manifest: InputPluginManifest;
  readonly manifestPath: string;
  readonly entryPath: string;
  readonly strategy?: ParserStrategy;
}

/**
 * O06 C2 输入源插件注册表：严格受 --workdir 隔离与 --use-plugins 显式门禁保护
 */
export class InputPluginRegistry {
  private readonly loaded = new Map<string, LoadedInputPlugin>();

  public listLoaded(): readonly LoadedInputPlugin[] {
    return [...this.loaded.values()];
  }

  public get(id: string): LoadedInputPlugin | undefined {
    return this.loaded.get(id);
  }

  /**
   * 从 workdir 内的插件目录扫描并加载指定（或全部）parser 插件注册到 ParserEngineRegistry
   */
  public async loadFromDirectory(options: {
    readonly pluginDir: string;
    readonly workdir: string;
    readonly usePlugins: boolean;
    readonly pluginIds?: readonly string[];
    readonly parserRegistry?: ParserEngineRegistry;
  }): Promise<readonly LoadedInputPlugin[]> {
    assertPluginsEnabled(options.usePlugins, "parse --plugin/--plugin-dir");
    const safeDir = assertWithinWorkdir(options.workdir, options.pluginDir);

    let entries: string[];
    try {
      const dirents = await fs.readdir(safeDir, { withFileTypes: true });
      entries = dirents.filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      throw new WireError("INVALID_INPUT", `Plugin directory not found: '${options.pluginDir}'`);
    }

    const filterIds =
      options.pluginIds && options.pluginIds.length > 0 ? new Set(options.pluginIds) : undefined;
    const newlyLoaded: LoadedInputPlugin[] = [];

    for (const dirName of entries.sort()) {
      const pluginRoot = assertWithinWorkdir(options.workdir, path.join(safeDir, dirName));
      const manifestPath = assertWithinWorkdir(
        pluginRoot,
        path.join(pluginRoot, "spec2agent-plugin.json"),
      );
      let raw: string;
      try {
        raw = await fs.readFile(manifestPath, "utf8");
      } catch {
        continue;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw);
      } catch (err) {
        throw new WireError(
          "INVALID_INPUT",
          `Malformed plugin manifest '${manifestPath}': ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const checked = InputPluginManifestSchema.safeParse(parsedJson);
      if (!checked.success) {
        throw new WireError(
          "INVALID_INPUT",
          `Invalid plugin manifest '${manifestPath}': ${checked.error.issues.map((i) => i.message).join("; ")}`,
        );
      }

      const manifest = checked.data;
      if (filterIds && !filterIds.has(manifest.id)) {
        continue;
      }

      // 严格将插件入口限定在其自身插件目录内，防止加载同 workdir 内无关脚本或越界路径
      const entryPath = assertWithinWorkdir(
        pluginRoot,
        path.resolve(pluginRoot, manifest.entry),
      );
      const entryExt = path.extname(entryPath).toLowerCase();
      if (!ALLOWED_PLUGIN_ENTRY_EXTS.has(entryExt)) {
        throw new WireError(
          "INVALID_INPUT",
          `Plugin '${manifest.id}' entry '${manifest.entry}' must use one of ${[...ALLOWED_PLUGIN_ENTRY_EXTS].join(", ")}`,
        );
      }

      let strategy: ParserStrategy | undefined;
      if (manifest.kind === "parser") {
        let candidate: unknown;
        try {
          const mod = (await import(pathToFileURL(entryPath).href)) as {
            default?: unknown;
            createParserStrategy?: () => ParserStrategy;
          };
          candidate =
            typeof mod.createParserStrategy === "function"
              ? mod.createParserStrategy()
              : typeof mod.default === "function"
                ? (mod.default as () => ParserStrategy)()
                : mod.default;
        } catch (err) {
          throw new WireError(
            "INVALID_INPUT",
            `Failed to load plugin '${manifest.id}' entry '${manifest.entry}': ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        if (
          !candidate ||
          typeof candidate !== "object" ||
          typeof (candidate as ParserStrategy).id !== "string" ||
          !Array.isArray((candidate as ParserStrategy).supportedFormats) ||
          typeof (candidate as ParserStrategy).canHandle !== "function" ||
          typeof (candidate as ParserStrategy).parse !== "function"
        ) {
          throw new WireError(
            "INVALID_INPUT",
            `Plugin '${manifest.id}' entry does not export a valid ParserStrategy`,
          );
        }
        strategy = candidate as ParserStrategy;
        if (options.parserRegistry) {
          const fmt: DocumentFormat = manifest.format ?? strategy.supportedFormats[0] ?? "text";
          for (const ext of manifest.extensions ?? []) {
            options.parserRegistry.registerExtension(ext, fmt);
          }
          options.parserRegistry.register(strategy, { role: "type-default" });
        }
      } else if (filterIds && options.parserRegistry) {
        throw new WireError(
          "INVALID_INPUT",
          `Plugin '${manifest.id}' has kind '${manifest.kind}' and cannot be loaded as a parser plugin`,
        );
      }

      const record: LoadedInputPlugin = {
        manifest,
        manifestPath,
        entryPath,
        ...(strategy ? { strategy } : {}),
      };
      this.loaded.set(manifest.id, record);
      newlyLoaded.push(record);
    }

    if (filterIds) {
      for (const wanted of filterIds) {
        if (!this.loaded.has(wanted)) {
          throw new WireError(
            "INVALID_INPUT",
            `Requested plugin '${wanted}' was not found under '${options.pluginDir}'`,
          );
        }
      }
    }

    return newlyLoaded;
  }
}
