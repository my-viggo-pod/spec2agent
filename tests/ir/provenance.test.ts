import { describe, expect, it } from "vitest";
import { WireError } from "../../src/cli/exit-codes.js";
import { canonicalStringify, computeContentHash } from "../../src/ir/hash.js";
import { validateProvenanceEnvelope } from "../../src/ir/provenance.js";

describe("ProvenanceEnvelope & deterministic hashing", () => {
  it("produces identical SHA-256 hash regardless of object key insertion order", () => {
    const a = {
      z: 1,
      nested: { b: "two", a: "one" },
      list: [{ k2: 2, k1: 1 }],
      omitMe: undefined,
    };
    const b = {
      list: [{ k1: 1, k2: 2 }],
      nested: { a: "one", b: "two" },
      z: 1,
    };

    expect(canonicalStringify(a)).toBe(canonicalStringify(b));
    const hashA = computeContentHash(a);
    const hashB = computeContentHash(b);
    expect(hashA).toBe(hashB);
    expect(hashA).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it("rejects missing contentHash or sourcePath with INVALID_INPUT (exit code 2)", () => {
    const valid = {
      artifactId: "art-1",
      sourcePath: "docs/api.md",
      contentHash: computeContentHash("hello"),
      producer: "api-forge/parser",
      producedAt: "2026-12-17T12:00:00Z",
      pageOrLineRef: "L1-L20",
    };

    expect(validateProvenanceEnvelope(valid)).toEqual(valid);

    const { contentHash: _c, ...withoutHash } = valid;
    try {
      validateProvenanceEnvelope(withoutHash);
      expect.unreachable("should throw WireError");
    } catch (err) {
      expect(err).toBeInstanceOf(WireError);
      expect((err as WireError).code).toBe("INVALID_INPUT");
      expect((err as WireError).exitCode).toBe(2);
    }

    const { sourcePath: _s, ...withoutPath } = valid;
    try {
      validateProvenanceEnvelope(withoutPath);
      expect.unreachable("should throw WireError");
    } catch (err) {
      expect(err).toBeInstanceOf(WireError);
      expect((err as WireError).code).toBe("INVALID_INPUT");
      expect((err as WireError).exitCode).toBe(2);
    }
  });
});
