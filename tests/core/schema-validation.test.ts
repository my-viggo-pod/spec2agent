import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseBridgeInput, validateSchema } from "../../src/core/schema-validation.js";

describe("core/schema-validation", () => {
  const SampleSchema = z.object({
    id: z.string().min(1),
    count: z.number().int().positive(),
  });

  it("returns typed data when payload matches Zod schema", () => {
    const valid = validateSchema(SampleSchema, { id: "abc", count: 3 }, "sample");
    expect(valid).toEqual({ id: "abc", count: 3 });
    expect(parseBridgeInput).toBe(validateSchema);
  });

  it("throws WireError INVALID_INPUT (exitCode 2) with field path details on failure", () => {
    try {
      validateSchema(SampleSchema, { id: "", count: -1 }, "bridge-test");
      expect.unreachable("Expected WireError");
    } catch (err) {
      expect(err).toMatchObject({
        code: "INVALID_INPUT",
        exitCode: 2,
      });
      expect((err as Error).message).toContain("bridge-test validation failed:");
      expect((err as Error).message).toContain("id:");
      expect((err as Error).message).toContain("count:");
    }
  });
});
