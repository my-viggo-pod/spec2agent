import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client/streamableHttp";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultDispatcher } from "../../src/cli/main.js";
import { DYNAMIC_MCP_META_TOOL_NAMES } from "../../src/mcp/self-mcp-server.js";
import { searchSelfMcpTools, SELF_MCP_TOOLS } from "../../src/mcp/tool-registry.js";
import { startSelfMcpHttpServer } from "../../src/mcp/transports.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

describe("mcp/dynamic-mode (--tool-mode dynamic)", () => {
  it("searchSelfMcpTools filters by keyword and respects limit", () => {
    expect(searchSelfMcpTools()).toHaveLength(11);
    const kbTools = searchSelfMcpTools("kb");
    expect(kbTools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["apiforge_kb_query", "apiforge_kb_sync", "apiforge_kb_recall_test"]),
    );
    expect(searchSelfMcpTools(undefined, 2)).toHaveLength(2);
  });

  it("exposes only search_tools and execute_tool and executes validated tools end-to-end", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "apiforge-dyn-mcp-"));
    tempDirs.push(tmp);
    await fs.writeFile(
      path.join(tmp, "demo.json"),
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Dynamic Demo", version: "1.0.0" },
        paths: {
          "/health": {
            get: { operationId: "getHealth", responses: { "200": { description: "OK" } } },
          },
        },
      }),
      "utf8",
    );

    const token = "dynamic-mode-secret-token";
    const srv = await startSelfMcpHttpServer({
      dispatcher: createDefaultDispatcher(),
      workdir: tmp,
      transport: "http",
      toolMode: "dynamic",
      port: 0,
      authToken: token,
    });

    try {
      const transport = new StreamableHTTPClientTransport(new URL(srv.url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
      const client = new Client({ name: "dyn-client", version: "0.1.0" }, { capabilities: {} });
      await client.connect(transport);
      try {
        const listed = await client.listTools();
        expect(listed.tools.map((t) => t.name).sort()).toEqual([...DYNAMIC_MCP_META_TOOL_NAMES].sort());

        const searchRes = await client.callTool({
          name: "search_tools",
          arguments: { query: "preview" },
        });
        expect(searchRes.isError).toBeFalsy();
        const searchEnv = JSON.parse((searchRes.content as Array<{ text: string }>)[0]!.text);
        expect(searchEnv.ok).toBe(true);
        expect(searchEnv.data.tools.map((t: { name: string }) => t.name)).toContain("apiforge_preview");
        expect(searchEnv.data.total).toBeGreaterThanOrEqual(1);

        const allSearch = await client.callTool({ name: "search_tools", arguments: {} });
        const allEnv = JSON.parse((allSearch.content as Array<{ text: string }>)[0]!.text);
        expect(allEnv.data.total).toBe(SELF_MCP_TOOLS.length);

        const execRes = await client.callTool({
          name: "execute_tool",
          arguments: {
            name: "apiforge_preview",
            arguments: { input: "demo.json", output: "dyn-preview" },
          },
        });
        expect(execRes.isError).toBeFalsy();
        const execEnv = JSON.parse((execRes.content as Array<{ text: string }>)[0]!.text);
        expect(execEnv.ok).toBe(true);
        expect(execEnv.data.endpointCount).toBe(1);

        const unknownRes = await client.callTool({
          name: "execute_tool",
          arguments: { name: "apiforge_does_not_exist", arguments: {} },
        });
        expect(unknownRes.isError).toBe(true);
        const unknownEnv = JSON.parse((unknownRes.content as Array<{ text: string }>)[0]!.text);
        expect(unknownEnv.error.code).toBe("INVALID_ARGUMENT");
      } finally {
        await transport.close().catch(() => {});
      }
    } finally {
      await srv.close();
    }
  });
});
