import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { errorCode, resolveSafeTestDatabaseUrl } from "./test-support/database";

const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

async function resetToEmptySchema(client: Client): Promise<void> {
  await client.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
  await client.query("DROP SCHEMA IF EXISTS public CASCADE");
  await client.query("CREATE SCHEMA public");
}

describe("migrations", () => {
  it("applies on an empty schema and a second run is a no-op", async () => {
    const client = new Client({ connectionString: resolveSafeTestDatabaseUrl() });
    await client.connect();
    try {
      await resetToEmptySchema(client);
      const db = drizzle(client);

      await migrate(db, { migrationsFolder });
      const first = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
      );
      expect(first.rows[0]?.n).toBeGreaterThanOrEqual(3);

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

  it("backfills ratings and legacy claims when upgrading the previous schema", async () => {
    const client = new Client({ connectionString: resolveSafeTestDatabaseUrl() });
    await client.connect();
    try {
      await resetToEmptySchema(client);

      const journalRaw = await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8");
      const journal = JSON.parse(journalRaw) as {
        entries: Array<{ idx: number; when: number; tag: string }>;
      };
      const priorEntries = journal.entries.filter((entry) => entry.idx <= 1);
      for (const entry of priorEntries) {
        const sql = await readFile(join(migrationsFolder, `${entry.tag}.sql`), "utf8");
        await client.query(sql);
      }
      const lastPrior = priorEntries.at(-1);
      if (lastPrior === undefined) throw new Error("Missing prior migration entries");
      await client.query("CREATE SCHEMA drizzle");
      await client.query(
        `CREATE TABLE drizzle.__drizzle_migrations (
           id SERIAL PRIMARY KEY,
           hash text NOT NULL,
           created_at bigint
         )`,
      );
      await client.query(
        "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
        ["prior-schema-test", lastPrior.when],
      );

      await client.query(
        `INSERT INTO repos (github_id, node_id, owner, name, full_name)
         VALUES (970001, 'R_legacy', 'legacy-org', 'legacy-repo', 'legacy-org/legacy-repo')`,
      );
      await client.query(
        "INSERT INTO users (github_id, login) VALUES (970001, 'legacy-user') RETURNING id",
      );
      const repoId = (
        await client.query<{ id: string }>("SELECT id FROM repos WHERE github_id = 970001")
      ).rows[0]?.id;
      const userId = (
        await client.query<{ id: string }>("SELECT id FROM users WHERE github_id = 970001")
      ).rows[0]?.id;
      if (repoId === undefined || userId === undefined) {
        throw new Error("Legacy fixture rows missing");
      }
      const issueRows = [
        { gid: 970011, num: 1, difficulty: "easy", source: "heuristic", points: 10 },
        { gid: 970012, num: 2, difficulty: "medium", source: "label", points: 30 },
        { gid: 970013, num: 3, difficulty: "hard", source: "manual", points: 80 },
      ];
      const issueIds: Record<number, string> = {};
      for (const row of issueRows) {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO issues (
             github_id, node_id, repo_id, number, title, state,
             github_created_at, github_updated_at, difficulty, difficulty_source, points
           ) VALUES ($1, $2, $3, $4, $5, 'open', now(), now(), $6, $7, $8)
           RETURNING id`,
          [
            row.gid,
            `I_legacy_${row.num}`,
            repoId,
            row.num,
            `Legacy ${row.difficulty} issue`,
            row.difficulty,
            row.source,
            row.points,
          ],
        );
        const id = inserted.rows[0]?.id;
        if (id === undefined) throw new Error("Legacy issue insert returned no id");
        issueIds[row.gid] = id;
      }
      await client.query(
        `INSERT INTO claims (
           user_id, issue_id, difficulty_at_claim, points_at_claim, status
         ) VALUES ($1, $2, 'medium', 30, 'active')`,
        [userId, issueIds[970012]],
      );

      await migrate(drizzle(client), { migrationsFolder });

      const issues = await client.query<{
        github_id: string;
        difficulty: string;
        difficulty_source: string;
        rating: number;
        rating_source: string;
        points: number;
        rating_reasons: string[];
      }>(
        `SELECT github_id::text AS github_id, difficulty::text AS difficulty,
           difficulty_source::text AS difficulty_source, rating,
           rating_source::text AS rating_source, points, rating_reasons
         FROM issues ORDER BY github_id`,
      );
      expect(
        issues.rows.map((row) => ({
          gid: row.github_id,
          difficulty: row.difficulty,
          source: row.difficulty_source,
          rating: row.rating,
          ratingSource: row.rating_source,
          points: row.points,
        })),
      ).toEqual([
        {
          gid: "970011",
          difficulty: "easy",
          source: "heuristic",
          rating: 600,
          ratingSource: "heuristic",
          points: 60,
        },
        {
          gid: "970012",
          difficulty: "medium",
          source: "label",
          rating: 1200,
          ratingSource: "label",
          points: 120,
        },
        {
          gid: "970013",
          difficulty: "hard",
          source: "manual",
          rating: 2000,
          ratingSource: "manual",
          points: 200,
        },
      ]);
      for (const row of issues.rows) {
        expect(row.rating_reasons).toHaveLength(1);
        expect(row.rating_reasons[0]).toContain("Backfilled legacy");
      }

      const claim = await client.query<{
        difficulty: string;
        rating: number;
        points: number;
      }>(
        `SELECT difficulty_at_claim::text AS difficulty, rating_at_claim AS rating,
           points_at_claim AS points
         FROM claims`,
      );
      expect(claim.rows).toEqual([{ difficulty: "medium", rating: 1200, points: 30 }]);

      let violation: unknown;
      try {
        await client.query("UPDATE issues SET points = 50 WHERE github_id = 970011");
      } catch (error) {
        violation = error;
      }
      expect(errorCode(violation)).toBe("23514");
    } finally {
      try {
        await resetToEmptySchema(client);
        await migrate(drizzle(client), { migrationsFolder });
      } finally {
        await client.end();
      }
    }
  });
});
