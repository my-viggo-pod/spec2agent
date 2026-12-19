import { describe, expect, it } from "vitest";
import {
  VALID_CHUNKER_KINDS,
  VALID_EMBEDDING_ENGINES,
  resolveChunkingStrategy,
  resolveEmbeddingStrategy,
} from "../../src/knowledge/strategy-factory.js";

describe("knowledge/strategy-factory", () => {
  it("exports canonical chunker and embedding engine lists", () => {
    expect(VALID_CHUNKER_KINDS).toEqual(["adaptive", "module"]);
    expect(VALID_EMBEDDING_ENGINES).toEqual(["auto", "noop", "loopback", "local-onnx"]);
  });

  it("resolves adaptive and module chunking strategies", () => {
    expect(resolveChunkingStrategy().id).toBe("weknora-adaptive-chunker");
    expect(resolveChunkingStrategy("adaptive").id).toBe("weknora-adaptive-chunker");
    expect(resolveChunkingStrategy("module").id).toBe("module-aggregated-chunker");
  });

  it("resolves embedding strategies across auto, noop, loopback, and local-onnx", () => {
    expect(resolveEmbeddingStrategy({}).id).toBe("noop-bm25");
    expect(resolveEmbeddingStrategy({ embeddingEngine: "noop" }).id).toBe("noop-bm25");
    expect(resolveEmbeddingStrategy({ embeddingEngine: "local-onnx" }).id).toBe(
      "local-onnx-embedding",
    );

    const autoLoopback = resolveEmbeddingStrategy({
      embeddingEngine: "auto",
      embeddingEndpoint: "http://127.0.0.1:11434/v1",
      embeddingModelId: "bge-m3",
    });
    expect(autoLoopback.id).toBe("loopback-embedding");

    const explicitLoopback = resolveEmbeddingStrategy({
      embeddingEngine: "loopback",
      embeddingEndpoint: "http://localhost:11434/v1",
      embeddingModelId: "nomic-embed-text",
    });
    expect(explicitLoopback.id).toBe("loopback-embedding");
  });

  it("throws INVALID_ARGUMENT when loopback engine is missing endpoint or modelId", () => {
    expect(() =>
      resolveEmbeddingStrategy({ embeddingEngine: "loopback", embeddingModelId: "bge-m3" }),
    ).toThrowError(/requires both --embedding-url/);
    expect(() =>
      resolveEmbeddingStrategy({
        embeddingEngine: "loopback",
        embeddingEndpoint: "http://127.0.0.1:11434/v1",
      }),
    ).toThrowError(/requires both --embedding-url/);
  });
});
