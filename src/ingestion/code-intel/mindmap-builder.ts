import type { ApiSpecIR } from "../../ir/api-spec-ir.js";
import type { CallGraphIR } from "../../ir/call-graph-ir.js";
import type { MindmapArtifact, MindmapNode } from "./types.js";

/**
 * 轻量 API 层级树构建器（C05 --with-mindmap 与后续 Optional O01 EvoSim 导出复用）
 */
export function buildApiMindmap(
  apiSpec: ApiSpecIR,
  callGraph?: CallGraphIR,
): MindmapArtifact {
  const endpointChildren: MindmapNode[] = [];

  for (const [apiPath, pathItem] of Object.entries(apiSpec.paths)) {
    for (const m of [
      "get",
      "post",
      "put",
      "patch",
      "delete",
      "head",
      "options",
      "trace",
    ] as const) {
      const op = pathItem[m];
      if (!op) continue;
      const opChildren: MindmapNode[] = [];
      for (const caller of op["x-callers"] ?? []) {
        opChildren.push({
          id: `caller:${m}:${apiPath}:${caller}`,
          label: `caller: ${caller}`,
          kind: "caller",
        });
      }
      for (const callee of op["x-callees"] ?? []) {
        opChildren.push({
          id: `callee:${m}:${apiPath}:${callee}`,
          label: `callee: ${callee}`,
          kind: "callee",
        });
      }
      endpointChildren.push({
        id: `op:${m}:${apiPath}`,
        label: `${m.toUpperCase()} ${apiPath}`,
        kind: "endpoint",
        meta: {
          ...(op.operationId ? { operationId: op.operationId } : {}),
          ...(op["x-source-ref"] ? { sourceRef: op["x-source-ref"] } : {}),
        },
        ...(opChildren.length > 0 ? { children: opChildren } : {}),
      });
    }
  }

  const schemaNames = Object.keys(
    ((apiSpec.components?.schemas ?? {}) as Record<string, unknown>),
  );
  const schemaChildren: MindmapNode[] = schemaNames.map((name) => ({
    id: `schema:${name}`,
    label: name,
    kind: "schema",
  }));

  const rootChildren: MindmapNode[] = [];
  if (endpointChildren.length > 0) {
    rootChildren.push({
      id: "group:endpoints",
      label: `Endpoints (${endpointChildren.length})`,
      kind: "tag",
      children: endpointChildren,
    });
  }
  if (schemaChildren.length > 0) {
    rootChildren.push({
      id: "group:schemas",
      label: `Schemas (${schemaChildren.length})`,
      kind: "tag",
      children: schemaChildren,
    });
  }

  return {
    title: apiSpec.info.title,
    generatedAt: new Date().toISOString(),
    root: {
      id: "root",
      label: apiSpec.info.title,
      kind: "root",
      meta: {
        openapi: apiSpec.openapi,
        callGraphNodes: callGraph?.nodes.length ?? 0,
        callGraphEdges: callGraph?.edges.length ?? 0,
      },
      children: rootChildren,
    },
  };
}
