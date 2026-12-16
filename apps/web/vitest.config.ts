import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@osquest/web",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
