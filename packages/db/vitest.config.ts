import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@osquest/db",
    environment: "node",
    include: ["src/**/*.test.ts"],
    globalSetup: ["./src/test-support/global-setup.ts"],
    // Integration tests share one database; run files one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
