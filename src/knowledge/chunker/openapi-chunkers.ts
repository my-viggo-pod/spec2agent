import type { ApiSpecIR, ApiSpecOperation } from "../../ir/api-spec-ir.js";
import { computeContentHash } from "../../ir/hash.js";
import type { ChunkRecord } from "../types.js";
import { estimateTokens } from "./token-estimator.js";

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"] as const;

/**
 * 策略一：OpenAPI 按端点切分（每个 paths.{method} 为一个 Chunk，overlap = 0）
 */
export function splitOpenApiByEndpoints(
  spec: ApiSpecIR,
  sourcePath: string,
): ChunkRecord[] {
  const chunks: ChunkRecord[] = [];
  let idx = 0;

  for (const [apiPath, pathItem] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      const op: ApiSpecOperation | undefined = pathItem[method];
      if (!op) continue;
      const endpointLabel = `${method.toUpperCase()} ${apiPath}`;
      const lines: string[] = [
        `Endpoint: ${endpointLabel}`,
        ...(op.operationId ? [`OperationId: ${op.operationId}`] : []),
        ...(op.summary ? [`Summary: ${op.summary}`] : []),
        ...(op.description ? [`Description: ${op.description}`] : []),
        ...(op.parameters ? [`Parameters: ${JSON.stringify(op.parameters)}`] : []),
        ...(op.requestBody ? [`RequestBody: ${JSON.stringify(op.requestBody)}`] : []),
        ...(op.responses ? [`Responses: ${JSON.stringify(op.responses)}`] : []),
        ...(op["x-callers"]?.length ? [`Callers: ${op["x-callers"].join(", ")}`] : []),
        ...(op["x-callees"]?.length ? [`Callees: ${op["x-callees"].join(", ")}`] : []),
      ];
      const text = lines.join("\n");
      const contentHash = computeContentHash(text);
      chunks.push({
        id: `spec2agent::ep::${op.operationId ?? `${method}_${apiPath.replace(/[^a-zA-Z0-9]+/g, "_")}`}::${idx}`,
        text,
        tokenCount: estimateTokens(text),
        chunkType: "endpoint",
        sourcePath,
        contentHash,
        endpoint: endpointLabel,
        ...(op.operationId ? { operationId: op.operationId } : {}),
        ...(op["x-source-ref"] ? { pageOrLineRef: op["x-source-ref"] } : {}),
        chunkIndex: idx,
      });
      idx += 1;
    }
  }

  return chunks;
}

/**
 * 策略二：OpenAPI 按模型切分（每个 components.schemas.{Name} 为一个 Chunk，overlap = 0）
 */
export function splitOpenApiByModels(
  spec: ApiSpecIR,
  sourcePath: string,
  startIndex = 0,
): ChunkRecord[] {
  const schemas = (spec.components?.schemas ?? {}) as Record<string, unknown>;
  const chunks: ChunkRecord[] = [];
  let idx = startIndex;

  for (const [schemaName, schemaDef] of Object.entries(schemas)) {
    const text = `Model: ${schemaName}\nSchema: ${JSON.stringify(schemaDef, null, 2)}`;
    chunks.push({
      id: `spec2agent::model::${schemaName}::${idx}`,
      text,
      tokenCount: estimateTokens(text),
      chunkType: "model",
      sourcePath,
      contentHash: computeContentHash(text),
      schemaName,
      pageOrLineRef: `components.schemas.${schemaName}`,
      chunkIndex: idx,
    });
    idx += 1;
  }

  return chunks;
}
