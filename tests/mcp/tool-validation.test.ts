import { describe, expect, it } from "vitest";
import {
  SELF_MCP_TOOLS,
  SELF_MCP_TOOL_BY_NAME,
  validateMcpToolArguments,
} from "../../src/mcp/tool-registry.js";

describe("mcp/tool-registry argument validation", () => {
  const kbQuerySpec = SELF_MCP_TOOL_BY_NAME.get("spec2agent_kb_query")!;
  const readCodeSpec = SELF_MCP_TOOL_BY_NAME.get("spec2agent_read_code")!;
  const parseSpec = SELF_MCP_TOOL_BY_NAME.get("spec2agent_parse")!;
  const genEvalSpec = SELF_MCP_TOOL_BY_NAME.get("spec2agent_gen_eval")!;

  it("registers all 11 MCP tools with object inputSchema", () => {
    expect(SELF_MCP_TOOLS).toHaveLength(13);
    for (const tool of SELF_MCP_TOOLS) {
      expect(tool.inputSchema.type).toBe("object");
    }
  });

  it("accepts valid arguments matching schema types and enums", () => {
    const validated = validateMcpToolArguments(kbQuerySpec, {
      q: "get pet",
      domain: "api",
      chunkTypes: ["endpoint", "schema"],
      topK: 5,
      driver: "local-sqlite",
      retrieval: "rrf",
    });
    expect(validated).toEqual({
      q: "get pet",
      domain: "api",
      chunkTypes: ["endpoint", "schema"],
      topK: 5,
      driver: "local-sqlite",
      retrieval: "rrf",
    });

    // Tools without required fields accept undefined / null / {}
    expect(validateMcpToolArguments(parseSpec, undefined)).toEqual({});
    expect(validateMcpToolArguments(parseSpec, null)).toEqual({});
  });

  it("rejects non-object raw arguments", () => {
    for (const bad of ["string", 42, true, ["a"]]) {
      expect(() => validateMcpToolArguments(parseSpec, bad)).toThrowError();
      try {
        validateMcpToolArguments(parseSpec, bad);
      } catch (err) {
        expect(err).toMatchObject({ code: "INVALID_ARGUMENT" });
      }
    }
  });

  it("rejects unknown extra keys", () => {
    expect(() =>
      validateMcpToolArguments(kbQuerySpec, {
        q: "ping",
        unexpectedFlag: "--workdir=/tmp",
      }),
    ).toThrowError(/Unknown argument 'unexpectedFlag'/);
  });

  it("rejects missing or blank required arguments", () => {
    for (const bad of [{}, { entry: "" }, { entry: "   " }, { entry: null }]) {
      expect(() => validateMcpToolArguments(readCodeSpec, bad)).toThrowError(
        /Missing required argument 'entry'/,
      );
    }
  });

  it("rejects mismatched primitive and array types", () => {
    expect(() => validateMcpToolArguments(kbQuerySpec, { q: 123 })).toThrowError(
      /must be a string/,
    );
    expect(() => validateMcpToolArguments(parseSpec, { enhance: "true" })).toThrowError(
      /must be a boolean/,
    );
    expect(() => validateMcpToolArguments(kbQuerySpec, { q: "ping", topK: 1.5 })).toThrowError(
      /must be an integer/,
    );
    expect(() => validateMcpToolArguments(kbQuerySpec, { q: "ping", topK: "5" })).toThrowError(
      /must be an integer/,
    );
    expect(() =>
      validateMcpToolArguments(kbQuerySpec, { q: "ping", chunkTypes: "endpoint" }),
    ).toThrowError(/must be an array/);
    expect(() =>
      validateMcpToolArguments(kbQuerySpec, { q: "ping", chunkTypes: ["endpoint", 99] }),
    ).toThrowError(/Array item in 'chunkTypes' .* must be a string/);
  });

  it("rejects invalid enum values", () => {
    expect(() =>
      validateMcpToolArguments(kbQuerySpec, { q: "ping", domain: "unknown-domain" }),
    ).toThrowError(/Invalid value 'unknown-domain'/);

    expect(() =>
      validateMcpToolArguments(genEvalSpec, {
        input: "openapi.json",
        output: "out",
        gateMode: "invalid-mode",
      }),
    ).toThrowError(/Invalid value 'invalid-mode'/);
  });

  it("encodes option values with --flag=value to prevent CLI flag injection", () => {
    const argv = parseSpec.toArgv({
      input: "--dry-run",
      emit: "openapi",
      enhance: true,
    });
    expect(argv).toEqual(["parse", "--input=--dry-run", "--emit=openapi", "--enhance"]);
  });
});
