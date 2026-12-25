import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { runWithStage } from "../../core/envelope.js";
import { WireError } from "../../core/exit-codes.js";
import { assertWithinWorkdir } from "../../core/workdir-guard.js";
import { loadApiSpecFile } from "../../verification/index.js";
import { queryCbmGraphEnrichment } from "./cbm-graph-client.js";
import { extractGoAst } from "./go-ast-extractor.js";
import { buildApiMindmap } from "./mindmap-builder.js";
import {
  fuseDocAndCodeSpecs,
  fuseToApiSpecAndMarkdown,
  summarizeApiSpecDrift,
} from "./openapi-fusion-engine.js";
import { extractPythonAst } from "./python-ast-extractor.js";
import { extractTsJsAst } from "./ts-morph-extractor.js";
import type {
  AstExtractionResult,
  CodeDriftSummary,
  CodeIntelDegraded,
  CodeIntelLang,
  GraphEnrichmentResult,
  ReadCodeRequest,
  ReadCodeResult,
} from "./types.js";

const IGNORED_SCAN_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "__pycache__",
  ".venv",
  "venv",
  "vendor",
  "target",
]);

const TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const JS_EXTS = new Set([".js", ".jsx", ".mjs", ".cjs"]);
const PY_EXTS = new Set([".py", ".pyi"]);
const GO_EXTS = new Set([".go"]);
const OTHER_SOURCE_EXTS = new Set([
  ".rs",
  ".java",
  ".kt",
  ".kts",
  ".rb",
  ".cs",
  ".cpp",
  ".cc",
  ".cxx",
  ".c",
  ".h",
  ".hpp",
  ".php",
  ".swift",
  ".scala",
  ".ex",
  ".exs",
  ".lua",
]);

function scanEntryFiles(entryPath: string): { rootDir: string; files: string[] } {
  if (!fsSync.existsSync(entryPath)) {
    throw new WireError("INVALID_INPUT", `Entry path does not exist: '${entryPath}'`);
  }
  const stat = fsSync.statSync(entryPath);
  if (stat.isFile()) {
    return { rootDir: path.dirname(entryPath), files: [entryPath] };
  }
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of fsSync.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith(".") || IGNORED_SCAN_DIRS.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) files.push(full);
    }
  };
  walk(entryPath);
  files.sort();
  return { rootDir: entryPath, files };
}

function detectEffectiveLang(
  entryPath: string,
  requested: CodeIntelLang,
): { lang: Exclude<CodeIntelLang, "auto">; rootDir: string; files: string[] } {
  const { rootDir, files } = scanEntryFiles(entryPath);
  if (requested !== "auto") {
    return { lang: requested, rootDir, files };
  }

  let hasTs = false;
  let hasJs = false;
  let hasPy = false;
  let hasGo = false;
  let hasOther = false;
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (TS_EXTS.has(ext)) hasTs = true;
    else if (JS_EXTS.has(ext)) hasJs = true;
    else if (PY_EXTS.has(ext)) hasPy = true;
    else if (GO_EXTS.has(ext)) hasGo = true;
    else if (OTHER_SOURCE_EXTS.has(ext)) hasOther = true;
  }

  if (hasTs) return { lang: "ts", rootDir, files };
  if (hasJs) return { lang: "js", rootDir, files };
  if (hasPy) return { lang: "python", rootDir, files };
  if (hasGo) return { lang: "go", rootDir, files };
  if (hasOther) return { lang: "other", rootDir, files };

  throw new WireError(
    "INVALID_INPUT",
    `No supported source files found under '${entryPath}'`,
  );
}

/**
 * 执行代码智能读取三层管线（TS/JS、Python、Go 原生 AST + 无原生 AST 通用图谱降级），
 * 可选融合 `--doc-spec` 文档 OpenAPI 并按 --out / --out-dir 安全落盘
 */
export async function runReadCodePipeline(
  req: ReadCodeRequest,
): Promise<ReadCodeResult> {
  const safeEntry = assertWithinWorkdir(req.workdir, req.entryPath);
  const safeDocSpec =
    req.docSpecPath !== undefined
      ? assertWithinWorkdir(req.workdir, req.docSpecPath)
      : undefined;

  const detected = await runWithStage(
    req.onStage,
    "scan",
    () => detectEffectiveLang(safeEntry, req.lang),
    undefined,
    (d) => ({ lang: d.lang, files: d.files.length }),
  );

  let ast: AstExtractionResult;
  let graph: GraphEnrichmentResult;
  let degraded: CodeIntelDegraded;
  let degradedReason: string | undefined;

  if (detected.lang === "other") {
    const scannedOther = detected.files.filter((f) =>
      OTHER_SOURCE_EXTS.has(path.extname(f).toLowerCase()),
    );
    ast = {
      entryPath: safeEntry,
      rootDir: detected.rootDir,
      lang: "other",
      filesScanned: scannedOther.length > 0 ? scannedOther : detected.files,
      symbols: [],
      staticRoutes: [],
    };
    graph = await queryCbmGraphEnrichment({
      rootDir: ast.rootDir,
      workdir: req.workdir,
      symbols: [],
      ...(req.cbmCommand !== undefined ? { cbmCommand: req.cbmCommand } : {}),
      ...(req.cbmArgs !== undefined ? { cbmArgs: req.cbmArgs } : {}),
    });
    degraded = "ast_fallback_graph";
    degradedReason =
      graph.degraded === "no_call_graph"
        ? `No native AST extractor for entry; graph service also unavailable (${graph.degradedReason ?? "unreachable"})`
        : "No native AST extractor for entry; fell back to codebase-memory-mcp graph index";
  } else {
    ast = await runWithStage(
      req.onStage,
      "ast",
      async () => {
        if (detected.lang === "ts" || detected.lang === "js") {
          return extractTsJsAst(safeEntry, detected.lang);
        }
        if (detected.lang === "python") {
          return extractPythonAst(safeEntry, req.workdir);
        }
        return extractGoAst(safeEntry, req.workdir);
      },
      { lang: detected.lang },
      (a) => ({ lang: detected.lang, symbols: a.symbols.length }),
    );

    if (req.withCallGraph) {
      graph = await runWithStage(
        req.onStage,
        "graph",
        () =>
          queryCbmGraphEnrichment({
            rootDir: ast.rootDir,
            workdir: req.workdir,
            symbols: ast.symbols,
            ...(req.cbmCommand !== undefined ? { cbmCommand: req.cbmCommand } : {}),
            ...(req.cbmArgs !== undefined ? { cbmArgs: req.cbmArgs } : {}),
          }),
        { enabled: true },
        (g) => ({ enabled: true, degraded: g.degraded }),
      );
    } else {
      graph = {
        routeBindings: [],
        implementsRelations: [],
        degraded: "no_call_graph",
        degradedReason: "Call-graph enrichment disabled",
      };
    }
    degraded = graph.degraded;
    degradedReason = graph.degradedReason;
  }

  const effectiveGraph: GraphEnrichmentResult = {
    ...graph,
    degraded,
    ...(degradedReason !== undefined ? { degradedReason } : {}),
  };

  let { apiSpec, markdown } = await runWithStage(
    req.onStage,
    "fuse",
    async () => {
      const codeOut = fuseToApiSpecAndMarkdown(ast, effectiveGraph);
      if (!safeDocSpec) {
        return codeOut;
      }
      const docSpec = await loadApiSpecFile(safeDocSpec);
      const fusedSpec = fuseDocAndCodeSpecs(docSpec, codeOut.apiSpec);
      const summary = summarizeApiSpecDrift(fusedSpec);
      const fusionBanner = [
        `> Fused with doc spec: \`${path.basename(safeDocSpec)}\` (fused=${summary.fused}, doc-only=${summary.docOnly}, code-only=${summary.codeOnly}, with-drift=${summary.withDrift})`,
        "",
      ].join("\n");
      return {
        apiSpec: fusedSpec,
        markdown: `${fusionBanner}${codeOut.markdown}`,
      };
    },
    { withMindmap: req.withMindmap, withDocSpec: safeDocSpec !== undefined },
    (out) => ({
      routes: Object.keys(out.apiSpec.paths).length,
      withMindmap: req.withMindmap,
      fused: safeDocSpec !== undefined,
    }),
  );

  const fused = safeDocSpec !== undefined;
  const driftSummary: CodeDriftSummary | undefined = fused
    ? summarizeApiSpecDrift(apiSpec)
    : undefined;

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
    lang: detected.lang,
    emit: req.emit,
    degraded,
    ...(degradedReason !== undefined ? { degradedReason } : {}),
    ...(fused ? { fused: true } : {}),
    ...(driftSummary !== undefined ? { driftSummary } : {}),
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
