import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@osquest/core",
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/fixtures/**"],
      thresholds: {
        lines: 95,
      },
    },
  },
});
