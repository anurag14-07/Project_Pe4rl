import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@osquest/config",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
