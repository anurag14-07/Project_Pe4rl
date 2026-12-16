import path from "node:path";
import { findWorkspaceRoot, loadEnvFile } from "./load-env";

export interface LoadTestEnvOptions {
  /** Overrides the default `<repo root>/.env.test` path. */
  readonly path?: string;
  /** When true (default), file values replace existing process.env values. */
  readonly override?: boolean;
}

/**
 * Loads the repository root `.env.test` into process.env for tests. Values from
 * the file override ambient environment variables by default so tests are
 * deterministic. Returns the path that was loaded.
 */
export function loadTestEnv(options: LoadTestEnvOptions = {}): string {
  const root = findWorkspaceRoot();
  const filePath = options.path ?? (root === undefined ? undefined : path.join(root, ".env.test"));
  if (filePath === undefined) {
    throw new Error("Could not locate the repository root to load .env.test.");
  }
  const loaded = loadEnvFile(filePath, { override: options.override ?? true });
  if (!loaded) {
    throw new Error(`Test env file not found at ${filePath}.`);
  }
  return filePath;
}
