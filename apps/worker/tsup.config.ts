import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  platform: "node",
  target: "node24",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  splitting: false,
  // Workspace packages export TypeScript source, so bundle them into the worker.
  noExternal: [/^@osquest\//],
});
