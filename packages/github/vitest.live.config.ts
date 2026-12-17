import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@osquest/github:live",
    environment: "node",
    include: ["live/**/*.test.ts"],
    testTimeout: 30_000,
  },
});
