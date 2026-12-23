import { describe, expect, it } from "vitest";
import {
  PLUGINS_ENABLED_DEFAULT,
  assertPluginsEnabled,
  validateStoreId,
} from "../../src/core/plugin-guard.js";

describe("core/plugin-guard", () => {
  it("defaults PLUGINS_ENABLED_DEFAULT to false (fail-closed)", () => {
    expect(PLUGINS_ENABLED_DEFAULT).toBe(false);
  });

  it("assertPluginsEnabled throws PERMISSION_DENIED when disabled and passes when enabled", () => {
    expect(() => assertPluginsEnabled(false, "dify-output-plugin")).toThrowError(
      /Plugin loading is disabled by default \(dify-output-plugin\)/,
    );
    try {
      assertPluginsEnabled(false, "ragflow-output-plugin");
      expect.unreachable("Expected WireError");
    } catch (err) {
      expect(err).toMatchObject({
        code: "PERMISSION_DENIED",
        exitCode: 8,
      });
    }

    expect(() => assertPluginsEnabled(true, "dify-output-plugin")).not.toThrow();
  });

  it("validateStoreId accepts valid safe store identifiers and trims whitespace", () => {
    expect(validateStoreId("default")).toBe("default");
    expect(validateStoreId("  store_01-prod  ")).toBe("store_01-prod");
    expect(validateStoreId("A")).toBe("A");
    const maxLenId = `s${"a".repeat(63)}`;
    expect(validateStoreId(maxLenId)).toBe(maxLenId);
  });

  it("validateStoreId rejects path traversal, separators, and NUL bytes with PERMISSION_DENIED", () => {
    for (const bad of ["../escape", "a/b", "a\\b", "good\0evil", ".."]) {
      expect(() => validateStoreId(bad)).toThrowError();
      try {
        validateStoreId(bad);
      } catch (err) {
        expect(err).toMatchObject({ code: "PERMISSION_DENIED", exitCode: 8 });
      }
    }
  });

  it("validateStoreId rejects malformed or oversized identifiers with INVALID_ARGUMENT", () => {
    for (const bad of ["", "   ", "-leading-dash", "_leading-under", "bad id", "a".repeat(65)]) {
      expect(() => validateStoreId(bad)).toThrowError();
      try {
        validateStoreId(bad);
      } catch (err) {
        expect(err).toMatchObject({ code: "INVALID_ARGUMENT" });
      }
    }
  });
});
