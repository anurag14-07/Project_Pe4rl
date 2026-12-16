import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@osquest/worker",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
