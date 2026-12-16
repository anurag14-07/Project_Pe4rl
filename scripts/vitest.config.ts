import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@osquest/scripts",
    environment: "node",
    include: ["lib/**/*.test.mjs"],
  },
});
