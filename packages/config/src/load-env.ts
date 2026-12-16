import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const WORKSPACE_MARKER = "pnpm-workspace.yaml";

function isRepoRoot(dir: string): boolean {
  return existsSync(path.join(dir, WORKSPACE_MARKER));
}

/**
 * Walks up from `startDir` looking for the workspace marker (pnpm-workspace.yaml).
 */
export function findRepoRoot(startDir: string = process.cwd()): string | undefined {
  // The lookup intentionally walks up at runtime in dev/test. Tell Turbopack not
  // to trace the dynamic path, which would otherwise bundle the whole repo.
  let current = path.resolve(/*turbopackIgnore: true*/ startDir);
  while (true) {
    if (isRepoRoot(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

function moduleDirectory(): string | undefined {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return undefined;
  }
}

/**
 * Finds the workspace root from either this module's location (works in source,
 * tsup output and Next bundles inside the repo) or the current working directory.
 * Returns undefined in deployments that have no workspace marker on disk.
 */
export function findWorkspaceRoot(): string | undefined {
  const starts = [moduleDirectory(), process.cwd()].filter(
    (value): value is string => value !== undefined,
  );
  for (const start of starts) {
    const root = findRepoRoot(start);
    if (root !== undefined) {
      return root;
    }
  }
  return undefined;
}

/**
 * Reads and parses a dotenv-style file with Node's built-in parser.
 * Error messages name only the file path, never its contents.
 */
export function parseEnvFile(filePath: string): Record<string, string> {
  let contents: string;
  try {
    contents = readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(`Unable to read env file at ${filePath}`, { cause: error });
  }
  try {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parseEnv(contents))) {
      if (value !== undefined) {
        result[key] = value;
      }
    }
    return result;
  } catch (error) {
    throw new Error(`Unable to parse env file at ${filePath}`, { cause: error });
  }
}

export interface LoadEnvOptions {
  /** When true, file values replace existing process.env values. Defaults to false. */
  readonly override?: boolean;
}

/**
 * Loads key/value pairs from a file into process.env. Returns false when the file
 * does not exist. Existing process.env values win unless `override` is true.
 */
export function loadEnvFile(filePath: string, options: LoadEnvOptions = {}): boolean {
  if (!existsSync(filePath)) {
    return false;
  }
  const parsed = parseEnvFile(filePath);
  const override = options.override ?? false;
  for (const [key, value] of Object.entries(parsed)) {
    if (override || process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
  return true;
}

/**
 * Loads `<repo root>/.env` if it exists. Shell/CI variables take precedence.
 */
export function loadRootEnvFile(): boolean {
  const root = findWorkspaceRoot();
  if (root === undefined) {
    return false;
  }
  return loadEnvFile(path.join(root, ".env"));
}
