import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@osquest/core",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
