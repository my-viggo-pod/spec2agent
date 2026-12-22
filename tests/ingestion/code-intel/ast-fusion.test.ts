import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCbmRows, parseTracePathOutput } from "../../../src/ingestion/code-intel/cbm-graph-client.js";
import { fuseToApiSpecAndMarkdown } from "../../../src/ingestion/code-intel/openapi-fusion-engine.js";
import { extractTsJsAst } from "../../../src/ingestion/code-intel/ts-morph-extractor.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("Code Intelligence AST, .d.ts precedence & CBM parsers", () => {
  it("prefers companion .d.ts declarations over JS source and extracts TSDoc", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-dts-"));
    tempDirs.push(tmpDir);

    await fs.writeFile(
      path.join(tmpDir, "users.js"),
      [
        "export function getUser(id) { return { id, name: 'alice' }; }",
        "app.get('/v1/users/:id', getUser);",
      ].join("\n"),
      "utf8",
    );

    await fs.writeFile(
      path.join(tmpDir, "users.d.ts"),
      [
        "export interface UserProfile { id: string; email?: string; }",
        "/**",
        " * Fetch user profile by id.",
        " * @param id Unique user identifier",
        " * @returns User profile object",
        " */",
        "export function getUser(id: string): Promise<UserProfile>;",
      ].join("\n"),
      "utf8",
    );

    const ast = extractTsJsAst(path.join(tmpDir, "users.js"), "auto");
    const getUserSym = ast.symbols.find((s) => s.name === "getUser");
    expect(getUserSym).toBeDefined();
    expect(getUserSym!.fromDts).toBe(true);
    expect(getUserSym!.parameters[0]!.typeText).toBe("string");
    expect(getUserSym!.parameters[0]!.description).toBe("Unique user identifier");
    expect(getUserSym!.tsdoc.returns).toBe("User profile object");
    expect(ast.symbols.some((s) => s.name === "UserProfile" && s.kind === "interface")).toBe(
      true,
    );
    expect(ast.staticRoutes).toHaveLength(1);

    const { apiSpec } = fuseToApiSpecAndMarkdown(ast, {
      routeBindings: [
        {
          method: "POST",
          path: "/v1/fallback-only",
          handlerName: "unmatchedHandler",
        },
      ],
      implementsRelations: [],
      degraded: "no_call_graph",
    });

    expect(apiSpec.paths["/v1/users/:id"]?.get?.operationId).toBe("getUser");
    expect(apiSpec.paths["/v1/fallback-only"]?.post?.description).toBe("待补充参数类型");
    expect(apiSpec.components?.schemas).toHaveProperty("UserProfile");
  });

  it("parses both CBM columnar text output and JSON responses", () => {
    const colText = [
      "rows: 2  (cols: n.name n.file_path n.start_line)",
      '  getUser src/users.ts "12"',
      '  createUser src/users.ts "28"',
      "returned: 2",
    ].join("\n");
    const rows = parseCbmRows(colText);
    expect(rows).toEqual([
      { "n.name": "getUser", "n.file_path": "src/users.ts", "n.start_line": "12" },
      { "n.name": "createUser", "n.file_path": "src/users.ts", "n.start_line": "28" },
    ]);

    const traceText = [
      "function: getUser",
      "direction: both",
      "callees: 1  (cols: qn hop)",
      "  app.db.findUserById 1",
      "callers: 1  (cols: qn hop)",
      "  app.routes.registerUserRoutes 1",
    ].join("\n");
    expect(parseTracePathOutput(traceText)).toEqual({
      callers: ["app.routes.registerUserRoutes"],
      callees: ["app.db.findUserById"],
    });
  });
});
