import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@osquest/worker",
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Integration tests share one test database; run files one at a time.
    fileParallelism: false,
  },
});
