import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SUPPORTED_AI_CLIENTS } from "../../src/assets/packager/types.js";
import { createDefaultDispatcher } from "../../src/cli/main.js";
import { CORE_CLI_TOOL_CATALOG } from "../../src/core/cli-tool-catalog.js";
import { SELF_MCP_TOOLS } from "../../src/mcp/tool-registry.js";
import { startSelfMcpHttpServer } from "../../src/mcp/transports.js";
import { runCapture } from "../helpers-cli.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

describe("TC-16 MCP SDK v2 (2026-07-28) & 11-Tool Parity", () => {
  it("aligns all 11 Self-MCP tools 1:1 with CORE_CLI_TOOL_CATALOG and implemented CLI commands", () => {
    expect(SELF_MCP_TOOLS).toHaveLength(13);
    expect(CORE_CLI_TOOL_CATALOG).toHaveLength(13);
    expect(SELF_MCP_TOOLS.map((t) => t.name).sort()).toEqual(
      CORE_CLI_TOOL_CATALOG.map((c) => c.mcpToolName).sort(),
    );

    const dispatcher = createDefaultDispatcher();
    const byName = new Map(dispatcher.listCommands().map((c) => [c.name, c]));
    for (const tool of SELF_MCP_TOOLS) {
      const cmd = byName.get(tool.cliCommand);
      expect(cmd, `CLI command '${tool.cliCommand}' missing`).toBeDefined();
      expect(cmd?.implemented).toBe(true);
    }

    expect([...SUPPORTED_AI_CLIENTS]).toEqual(["claude", "vscode", "cursor", "codex", "dify", "github"]);
  });

  it("answers MCP 2026-07-28 stateless server/discover over Streamable HTTP with Bearer auth", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc16-v2-"));
    tempDirs.push(tmp);
    const token = "mcp-v2-discover-token";
    const srv = await startSelfMcpHttpServer({
      dispatcher: createDefaultDispatcher(),
      workdir: tmp,
      transport: "http",
      port: 0,
      authToken: token,
    });

    try {
      const resp = await fetch(srv.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": "server/discover",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "server/discover",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientInfo": { name: "tc16-v2-client", version: "0.1.0" },
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      });
      const rawText = await resp.text();
      expect(resp.status, `unexpected status ${resp.status}: ${rawText}`).toBe(200);
      const jsonLine = rawText.trim().startsWith("{")
        ? rawText
        : rawText.split(/\r?\n/).find((l) => l.startsWith("data:"))?.slice(5).trim() ?? "{}";
      const body = JSON.parse(jsonLine) as {
        jsonrpc?: string;
        result?: { serverInfo?: { name?: string }; _meta?: Record<string, unknown> };
      };
      expect(body.jsonrpc).toBe("2.0");
      const metaServerInfo = body.result?._meta?.["io.modelcontextprotocol/serverInfo"] as
        | { name?: string }
        | undefined;
      expect(body.result?.serverInfo?.name ?? metaServerInfo?.name).toBe("spec2agent");
    } finally {
      await srv.close();
    }
  });

  it("returns exit code 5 (DEPENDENCY_MISSING) when package --mcp-generator openapi-mcp-generator binary is missing", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spec2agent-tc16-omg-"));
    tempDirs.push(tmp);
    const specPath = path.join(tmp, "pet.json");
    await fs.writeFile(
      specPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Pet API", version: "1.0.0" },
        paths: {
          "/pets": {
            get: { operationId: "listPets", responses: { "200": { description: "OK" } } },
          },
        },
      }),
      "utf8",
    );

    const prev = process.env.SPEC2AGENT_OPENAPI_MCP_GEN_BIN;
    process.env.SPEC2AGENT_OPENAPI_MCP_GEN_BIN = "nonexistent-openapi-mcp-generator-cli-xyz";
    try {
      const res = await runCapture([
        "--workdir",
        tmp,
        "package",
        "--input",
        specPath,
        "--output",
        path.join(tmp, "out"),
        "--mcp-generator",
        "openapi-mcp-generator",
        "--json",
      ]);
      expect(res.code).toBe(5);
      expect(res.json.error.code).toBe("DEPENDENCY_MISSING");
    } finally {
      if (prev === undefined) delete process.env.SPEC2AGENT_OPENAPI_MCP_GEN_BIN;
      else process.env.SPEC2AGENT_OPENAPI_MCP_GEN_BIN = prev;
    }
  });
});
