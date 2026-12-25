// Vitest 测试配置：覆盖 tests 目录下的全部单元测试与集成测试
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    passWithNoTests: true,
    testTimeout: 15_000,
  },
});
