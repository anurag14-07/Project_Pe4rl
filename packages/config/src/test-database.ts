import { existsSync } from "node:fs";
import path from "node:path";
import { findWorkspaceRoot, parseEnvFile } from "./load-env";
import type { EnvSource } from "./schema-helpers";

export const TEST_DATABASE_URL_VARIABLE = "TEST_DATABASE_URL";
export const TEST_DATABASE_ENV_FILE = ".env.test.local";

export class TestDatabaseConfigError extends Error {
  override readonly name = "TestDatabaseConfigError";
}

export interface DatabaseSourceOptions {
  /** Environment variables to read first. Defaults to `process.env`. */
  readonly env?: EnvSource;
  /**
   * Values of the repository root `.env`. Defaults to reading it. Pass `{}` to
   * isolate a call from the developer's real `.env` (used by tests).
   */
  readonly rootEnv?: EnvSource;
  /**
   * Values of `.env.test.local`. Defaults to reading it. Pass `{}` to isolate.
   */
  readonly localTestEnv?: EnvSource;
}

function readEnvFileIfPresent(filePath: string | undefined): EnvSource {
  if (filePath === undefined || !existsSync(filePath)) {
    return {};
  }
  try {
    return parseEnvFile(filePath);
  } catch {
    return {};
  }
}

function rootEnvValues(options: DatabaseSourceOptions): EnvSource {
  if (options.rootEnv !== undefined) {
    return options.rootEnv;
  }
  const root = findWorkspaceRoot();
  return readEnvFileIfPresent(root === undefined ? undefined : path.join(root, ".env"));
}

function localTestEnvValues(options: DatabaseSourceOptions): EnvSource {
  if (options.localTestEnv !== undefined) {
    return options.localTestEnv;
  }
  const root = findWorkspaceRoot();
  return readEnvFileIfPresent(
    root === undefined ? undefined : path.join(root, TEST_DATABASE_ENV_FILE),
  );
}

function validatePostgresUrl(value: string, variable: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TestDatabaseConfigError(
      `${variable} must be a valid postgres:// or postgresql:// URL.`,
    );
  }
  if (
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    url.hostname.length === 0
  ) {
    throw new TestDatabaseConfigError(
      `${variable} must be a valid postgres:// or postgresql:// URL.`,
    );
  }
  return value;
}

interface DatabaseIdentity {
  readonly host: string;
  readonly port: string;
  readonly database: string;
}

/**
 * Connection identity used only for equality checks. Never returned to logs.
 * Neon exposes the same branch through two hostnames, `<endpoint>.<region>...`
 * and `<endpoint>-pooler.<region>...`, so a trailing "-pooler" on the first
 * host label is stripped before comparing.
 */
function databaseIdentity(value: string): DatabaseIdentity {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  const labels = hostname.split(".");
  const first = labels[0] ?? "";
  if (first.endsWith("-pooler")) {
    labels[0] = first.slice(0, -"-pooler".length);
  }
  const rawDatabase = decodeURIComponent(url.pathname.replace(/^\//, ""));
  const user = decodeURIComponent(url.username);
  return {
    host: labels.join("."),
    port: url.port === "" ? "5432" : url.port,
    database: rawDatabase === "" ? user : rawDatabase,
  };
}

/** True when both URLs resolve to the same Postgres database (pooler-aware). */
export function isSameDatabase(first: string, second: string): boolean {
  let a: DatabaseIdentity;
  let b: DatabaseIdentity;
  try {
    a = databaseIdentity(first);
    b = databaseIdentity(second);
  } catch {
    return false;
  }
  return a.host === b.host && a.port === b.port && a.database === b.database;
}

/**
 * Resolves `DATABASE_URL` (process env, then root `.env`). Only for tooling such
 * as migration/seed scripts. Tests must use `resolveTestDatabaseUrl`.
 */
export function resolveDatabaseUrl(options: DatabaseSourceOptions = {}): string {
  const env = options.env ?? process.env;
  const raw = env.DATABASE_URL?.trim() || rootEnvValues(options).DATABASE_URL?.trim();
  if (!raw) {
    throw new TestDatabaseConfigError(
      "DATABASE_URL is not set. Add it to the environment or the repository root .env.",
    );
  }
  return validatePostgresUrl(raw, "DATABASE_URL");
}

function devDatabaseUrl(options: DatabaseSourceOptions): string | undefined {
  const env = options.env ?? process.env;
  const raw = env.DATABASE_URL?.trim() || rootEnvValues(options).DATABASE_URL?.trim();
  if (!raw) {
    return undefined;
  }
  try {
    return validatePostgresUrl(raw, "DATABASE_URL");
  } catch {
    return undefined;
  }
}

export function assertSafeTestDatabaseUrl(
  testUrl: string,
  options: DatabaseSourceOptions = {},
): void {
  const validated = validatePostgresUrl(testUrl, TEST_DATABASE_URL_VARIABLE);
  const dev = devDatabaseUrl(options);
  if (dev !== undefined && isSameDatabase(validated, dev)) {
    throw new TestDatabaseConfigError(
      "Refusing to use TEST_DATABASE_URL because it points at the same database as " +
        "DATABASE_URL. Integration tests must use a separate database or branch; see docs/ENV.md.",
    );
  }
}

/**
 * Resolves the integration-test database URL from `TEST_DATABASE_URL` in the
 * environment or, failing that, from the git-ignored `.env.test.local`. Never
 * takes its value from `.env`, and refuses to proceed when the result is the
 * same database as `DATABASE_URL` (pooled and direct Neon endpoints compare equal).
 */
export function resolveTestDatabaseUrl(options: DatabaseSourceOptions = {}): string {
  const env = options.env ?? process.env;
  let raw = env.TEST_DATABASE_URL?.trim();
  if (!raw) {
    raw = localTestEnvValues(options).TEST_DATABASE_URL?.trim();
  }
  if (!raw) {
    throw new TestDatabaseConfigError(
      "TEST_DATABASE_URL is not set. Set it in the environment or add TEST_DATABASE_URL " +
        `to the git-ignored ${TEST_DATABASE_ENV_FILE} file. Integration tests never use DATABASE_URL.`,
    );
  }
  const validated = validatePostgresUrl(raw, TEST_DATABASE_URL_VARIABLE);
  assertSafeTestDatabaseUrl(validated, options);
  return validated;
}
