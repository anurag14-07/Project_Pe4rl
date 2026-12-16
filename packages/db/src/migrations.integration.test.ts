import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { resolveSafeTestDatabaseUrl } from "./test-support/database";

const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

describe("migrations", () => {
  it("applies on an empty schema and a second run is a no-op", async () => {
    const client = new Client({ connectionString: resolveSafeTestDatabaseUrl() });
    await client.connect();
    try {
      await client.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
      await client.query("DROP SCHEMA IF EXISTS public CASCADE");
      await client.query("CREATE SCHEMA public");
      const db = drizzle(client);

      await migrate(db, { migrationsFolder });
      const first = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
      );
      expect(first.rows[0]?.n).toBeGreaterThanOrEqual(2);

      const tables = await client.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
      );
      const tableNames = tables.rows.map((row) => row.table_name);
      for (const expected of [
        "users",
        "accounts",
        "sessions",
        "verification_tokens",
        "repos",
        "issues",
        "claims",
        "point_events",
        "submissions",
        "decorations",
        "user_decorations",
        "job_runs",
        "http_cache",
        "audit_log",
        "repo_maintainers",
        "repo_snapshots",
      ]) {
        expect(tableNames).toContain(expected);
      }

      const views = await client.query<{ matviewname: string }>(
        "SELECT matviewname FROM pg_matviews WHERE schemaname = 'public'",
      );
      expect(views.rows.map((row) => row.matviewname).sort()).toEqual([
        "leaderboard_all_time",
        "leaderboard_monthly",
      ]);

      await migrate(db, { migrationsFolder });
      const second = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
      );
      expect(second.rows[0]?.n).toBe(first.rows[0]?.n);
    } finally {
      await client.end();
    }
  });
});
