import { resolveTestDatabaseUrl } from "@osquest/config";
import { createDb, type DatabaseHandle } from "../client";

/** Resolves TEST_DATABASE_URL and runs the safety guard (separate from DATABASE_URL). */
export function resolveSafeTestDatabaseUrl(): string {
  return resolveTestDatabaseUrl();
}

/**
 * Handles created by openTestDatabase() after the TEST_DATABASE_URL guard
 * passed. Destructive test helpers reject any other handle (for example one
 * built directly with createDb()).
 */
const guardedTestHandles = new WeakSet<DatabaseHandle>();

export function openTestDatabase(): DatabaseHandle {
  const handle = createDb(resolveSafeTestDatabaseUrl(), {
    max: 5,
    connectionTimeoutMillis: 15_000,
  });
  guardedTestHandles.add(handle);
  return handle;
}

export function errorCode(error: unknown): string | undefined {
  // Drizzle wraps driver errors in DrizzleQueryError with the pg error in `cause`.
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") {
      return code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Concatenated messages from an error and its cause chain (Drizzle wraps pg errors). */
export function errorChainText(error: unknown): string {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) {
      break;
    }
    if (current instanceof Error && current.message.length > 0) {
      messages.push(current.message);
    }
    current = (current as { cause?: unknown }).cause;
  }
  return messages.join(" | ");
}

export function scrubSecrets(text: string): string {
  return text
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted-url]")
    .replace(/@[^\s/]+/g, "@[redacted-host]");
}

const TEST_TABLES = [
  "analytics_page_views",
  "rate_limit_buckets",
  "ai_daily_usage",
  "audit_log",
  "http_cache",
  "job_runs",
  "user_equipped_badges",
  "user_equipped_frames",
  "user_notifications",
  "user_decorations",
  "decorations",
  "point_events",
  "claims",
  "submissions",
  "repo_snapshots",
  "repo_maintainers",
  "repo_discovery_request_items",
  "repo_discovery_requests",
  "repo_ingestion_queue",
  "issues",
  "repos",
  "verification_tokens",
  "sessions",
  "accounts",
  "users",
] as const;

/**
 * Clears every table between test files. Only handles opened by
 * openTestDatabase() (after the TEST_DATABASE_URL guard passed) are accepted.
 * The append-only triggers on point_events are disabled only for this
 * test-database cleanup and always re-enabled in a finally block.
 */
export async function resetTestData(handle: DatabaseHandle): Promise<void> {
  if (!guardedTestHandles.has(handle)) {
    throw new Error(
      "Refusing to reset test data: the database handle was not opened by openTestDatabase() " +
        "after the TEST_DATABASE_URL safety guard passed.",
    );
  }
  const client = await handle.pool.connect();
  try {
    await client.query(`ALTER TABLE "point_events" DISABLE TRIGGER USER`);
    await client.query(
      `TRUNCATE TABLE ${TEST_TABLES.map((name) => `"${name}"`).join(", ")} RESTART IDENTITY CASCADE`,
    );
    await client.query(`REFRESH MATERIALIZED VIEW leaderboard_all_time`);
    await client.query(`REFRESH MATERIALIZED VIEW leaderboard_monthly`);
    await client.query(`REFRESH MATERIALIZED VIEW leaderboard_language`);
  } finally {
    await client.query(`ALTER TABLE "point_events" ENABLE TRIGGER USER`).catch(() => {});
    client.release();
  }
}
