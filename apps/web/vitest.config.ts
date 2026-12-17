import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "src");

export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: { "@": srcDir },
  },
  test: {
    name: "@osquest/web",
    // Development React emits duplicate-key warnings; production strips them.
    env: { NODE_ENV: "development" },
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
