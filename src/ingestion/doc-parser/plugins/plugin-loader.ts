import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { WireError } from "../../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../../core/workdir-guard.js";
import { DocumentFormatSchema, type DocumentFormat } from "../../../ir/document-ir.js";
import type { ParserEngineRegistry } from "../registry.js";
import type { ParserStrategy } from "../types.js";

/** 全局调优参数 plugins.enabled_default = false（默认关闭，须显式 --use-plugins 启用） */
export const PLUGINS_ENABLED_DEFAULT = false;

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
 * 强校验 --use-plugins 显式门禁：plugins.enabled_default = false
 */
export function assertPluginsEnabled(usePlugins: boolean, context: string): void {
  if (!usePlugins) {
    throw new WireError(
      "PERMISSION_DENIED",
      `Plugin loading is disabled by default (${context})`,
      {
        hint: "Pass --use-plugins to explicitly enable local plugin loading (plugins.enabled_default = false)",
      },
    );
  }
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
      const manifestPath = assertWithinWorkdir(
        options.workdir,
        path.join(safeDir, dirName, "apiforge-plugin.json"),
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

      const entryPath = assertWithinWorkdir(
        options.workdir,
        path.resolve(path.dirname(manifestPath), manifest.entry),
      );

      let strategy: ParserStrategy | undefined;
      if (manifest.kind === "parser") {
        const mod = (await import(pathToFileURL(entryPath).href)) as {
          default?: unknown;
          createParserStrategy?: () => ParserStrategy;
        };
        const candidate =
          typeof mod.createParserStrategy === "function"
            ? mod.createParserStrategy()
            : typeof mod.default === "function"
              ? (mod.default as () => ParserStrategy)()
              : mod.default;

        if (
          !candidate ||
          typeof candidate !== "object" ||
          typeof (candidate as ParserStrategy).id !== "string" ||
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
