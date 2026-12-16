import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@osquest/db",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
