import fs from "node:fs/promises";
import path from "node:path";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import { queryCbmGraphEnrichment } from "./cbm-graph-client.js";
import { buildApiMindmap } from "./mindmap-builder.js";
import { fuseToApiSpecAndMarkdown } from "./openapi-fusion-engine.js";
import { extractTsJsAst } from "./ts-morph-extractor.js";
import type {
  GraphEnrichmentResult,
  ReadCodeRequest,
  ReadCodeResult,
} from "./types.js";

/**
 * 执行代码智能读取三层管线并按 --out / --out-dir 安全落盘
 */
export async function runReadCodePipeline(
  req: ReadCodeRequest,
): Promise<ReadCodeResult> {
  const safeEntry = assertWithinWorkdir(req.workdir, req.entryPath);
  const ast = extractTsJsAst(safeEntry, req.lang);

  let graph: GraphEnrichmentResult;
  if (req.withCallGraph) {
    graph = await queryCbmGraphEnrichment({
      rootDir: ast.rootDir,
      workdir: req.workdir,
      symbols: ast.symbols,
      ...(req.cbmCommand !== undefined ? { cbmCommand: req.cbmCommand } : {}),
      ...(req.cbmArgs !== undefined ? { cbmArgs: req.cbmArgs } : {}),
    });
  } else {
    graph = {
      routeBindings: [],
      implementsRelations: [],
      degraded: "no_call_graph",
      degradedReason: "Call-graph enrichment disabled",
    };
  }

  const { apiSpec, markdown } = fuseToApiSpecAndMarkdown(ast, graph);
  const mindmap = req.withMindmap
    ? buildApiMindmap(apiSpec, graph.callGraph)
    : undefined;

  const writtenFiles: string[] = [];
  if (req.outDir) {
    const safeOutDir = assertWithinWorkdir(req.workdir, req.outDir);
    await fs.mkdir(safeOutDir, { recursive: true });

    if (req.emit === "openapi" || req.emit === "all") {
      const target = path.join(safeOutDir, "openapi.json");
      await fs.writeFile(target, `${JSON.stringify(apiSpec, null, 2)}\n`, "utf8");
      writtenFiles.push(target);
    }
    if (req.emit === "md" || req.emit === "all") {
      const target = path.join(safeOutDir, "api.md");
      await fs.writeFile(target, `${markdown}\n`, "utf8");
      writtenFiles.push(target);
    }
    if (graph.callGraph) {
      const target = path.join(safeOutDir, "call-graph.json");
      await fs.writeFile(
        target,
        `${JSON.stringify(graph.callGraph, null, 2)}\n`,
        "utf8",
      );
      writtenFiles.push(target);
    }
    if (mindmap) {
      const target = path.join(safeOutDir, "mindmap.json");
      await fs.writeFile(target, `${JSON.stringify(mindmap, null, 2)}\n`, "utf8");
      writtenFiles.push(target);
    }
  } else if (req.outFile) {
    const safeOutFile = assertWithinWorkdir(req.workdir, req.outFile);
    await fs.mkdir(path.dirname(safeOutFile), { recursive: true });
    const content =
      req.emit === "md"
        ? `${markdown}\n`
        : `${JSON.stringify(apiSpec, null, 2)}\n`;
    await fs.writeFile(safeOutFile, content, "utf8");
    writtenFiles.push(safeOutFile);
  }

  return {
    entryPath: safeEntry,
    lang: req.lang,
    emit: req.emit,
    degraded: graph.degraded,
    ...(graph.degradedReason !== undefined
      ? { degradedReason: graph.degradedReason }
      : {}),
    apiSpec,
    markdown,
    ...(graph.callGraph !== undefined ? { callGraph: graph.callGraph } : {}),
    ...(mindmap !== undefined ? { mindmap } : {}),
    astSummary: {
      filesScanned: ast.filesScanned.length,
      symbolCount: ast.symbols.length,
      routeCount: Object.keys(apiSpec.paths).length,
    },
    writtenFiles,
  };
}
