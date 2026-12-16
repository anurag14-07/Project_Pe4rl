import { fileURLToPath } from "node:url";
import { resolveTestDatabaseUrl } from "@osquest/config";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { errorCode, scrubSecrets } from "./database";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

/**
 * Guarded global setup for the integration suite: refuses to run without a
 * separate TEST_DATABASE_URL, resets the test schema and applies migrations.
 * Connection details never appear in thrown messages.
 */
export default async function setup(): Promise<void> {
  const url = resolveTestDatabaseUrl();
  const client = new Client({
    connectionString: url,
    connectionTimeoutMillis: 15_000,
    application_name: "osquest-test-setup",
  });

  try {
    await client.connect();
  } catch (error) {
    const code = errorCode(error);
    throw new Error(
      `Could not connect to the integration test database${code ? ` (${code})` : ""}. ` +
        "Check TEST_DATABASE_URL or the git-ignored .env.test.local file.",
    );
  }

  try {
    // Drop the drizzle migration ledger too: otherwise re-running setup would
    // believe the migrations are applied and skip recreating the tables.
    await client.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public");
    const db = drizzle(client);
    await migrate(db, { migrationsFolder });
  } catch (error) {
    const code = errorCode(error);
    const message = error instanceof Error ? scrubSecrets(error.message) : "unknown error";
    throw new Error(
      `Integration test database setup failed${code ? ` (${code})` : ""}: ${message}`,
    );
  } finally {
    await client.end().catch(() => {});
  }
}
