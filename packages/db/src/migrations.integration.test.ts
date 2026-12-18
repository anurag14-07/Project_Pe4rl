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
      expect(first.rows[0]?.n).toBeGreaterThanOrEqual(5);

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
        "ai_daily_usage",
      ]) {
        expect(tableNames).toContain(expected);
      }

      const issueColumns = await client.query<{ column_name: string; is_nullable: string }>(
        `SELECT column_name, is_nullable FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'issues'`,
      );
      const issueColumnNames = issueColumns.rows.map((row) => row.column_name);
      expect(issueColumnNames).toEqual(
        expect.arrayContaining(["rating_model", "rating_prompt_version", "rating_input_hash"]),
      );
      expect(issueColumnNames).not.toContain("difficulty");
      expect(issueColumnNames).not.toContain("difficulty_source");
      expect(
        issueColumns.rows.find((row) => row.column_name === "mentioned_files_count")?.is_nullable,
      ).toBe("YES");

      const droppedType = await client.query(
        "SELECT 1 FROM pg_type WHERE typname = 'difficulty_source'",
      );
      expect(droppedType.rows).toEqual([]);
      const droppedIndex = await client.query(
        "SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'issues_state_difficulty_idx'",
      );
      expect(droppedIndex.rows).toEqual([]);
      const updatedAtTrigger = await client.query(
        `SELECT 1 FROM pg_trigger WHERE tgname = 'ai_daily_usage_set_updated_at'`,
      );
      expect(updatedAtTrigger.rows).toHaveLength(1);
      await client.query("INSERT INTO ai_daily_usage (day, calls) VALUES ('2026-12-18', 1)");
      await client.query("UPDATE ai_daily_usage SET calls = calls + 1 WHERE day = '2026-12-18'");

      const views = await client.query<{ matviewname: string }>(
        "SELECT matviewname FROM pg_matviews WHERE schemaname = 'public'",
      );
      expect(views.rows.map((row) => row.matviewname).sort()).toEqual([
        "leaderboard_all_time",
        "leaderboard_monthly",
      ]);

      const mentionedColumn = await client.query<{ is_nullable: string }>(
        `SELECT is_nullable FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'issues'
           AND column_name = 'mentioned_files_count'`,
      );
      expect(mentionedColumn.rows).toEqual([{ is_nullable: "YES" }]);

      await migrate(db, { migrationsFolder });
      const second = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
      );
      expect(second.rows[0]?.n).toBe(first.rows[0]?.n);
    } finally {
      await client.end();
    }
  });

  it("adds nullable mentioned_files_count and its check when upgrading from 0002", async () => {
    const client = new Client({ connectionString: resolveSafeTestDatabaseUrl() });
    await client.connect();
    try {
      await resetToEmptySchema(client);
      const journalRaw = await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8");
      const journal = JSON.parse(journalRaw) as {
        entries: Array<{ idx: number; when: number; tag: string }>;
      };
      const priorEntries = journal.entries.filter((entry) => entry.idx <= 2);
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
        ["prior-schema-0002-test", lastPrior.when],
      );

      const repo = await client.query<{ id: string }>(
        `INSERT INTO repos (github_id, node_id, owner, name, full_name)
         VALUES (980001, 'R_mention', 'mention-org', 'mention-repo', 'mention-org/mention-repo')
         RETURNING id`,
      );
      const repoId = repo.rows[0]?.id;
      if (repoId === undefined) throw new Error("Repo fixture missing");
      await client.query(
        `INSERT INTO issues (
           github_id, node_id, repo_id, number, title, state,
           github_created_at, github_updated_at, difficulty, difficulty_source,
           rating, rating_source, points
         ) VALUES (980011, 'I_mention', $1, 1, 'Legacy before mention count', 'open',
           now(), now(), 'easy', 'heuristic', 500, 'heuristic', 50)`,
        [repoId],
      );

      await migrate(drizzle(client), { migrationsFolder });

      const upgraded = await client.query<{ mentioned_files_count: number | null }>(
        "SELECT mentioned_files_count FROM issues WHERE github_id = 980011",
      );
      expect(upgraded.rows).toEqual([{ mentioned_files_count: null }]);

      let violation: unknown;
      try {
        await client.query("UPDATE issues SET mentioned_files_count = -1 WHERE github_id = 980011");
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
        rating: number;
        rating_source: string;
        points: number;
        rating_reasons: string[];
      }>(
        `SELECT github_id::text AS github_id, rating,
           rating_source::text AS rating_source, points, rating_reasons
         FROM issues ORDER BY github_id`,
      );
      expect(
        issues.rows.map((row) => ({
          gid: row.github_id,
          rating: row.rating,
          ratingSource: row.rating_source,
          points: row.points,
        })),
      ).toEqual([
        {
          gid: "970011",
          rating: 600,
          ratingSource: "heuristic",
          points: 60,
        },
        {
          gid: "970012",
          rating: 1200,
          ratingSource: "label",
          points: 120,
        },
        {
          gid: "970013",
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

  it("clamps legacy ratings, converts manual difficulty and preserves legacy claims when upgrading 0003", async () => {
    const client = new Client({ connectionString: resolveSafeTestDatabaseUrl() });
    await client.connect();
    try {
      await resetToEmptySchema(client);

      const journalRaw = await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8");
      const journal = JSON.parse(journalRaw) as {
        entries: Array<{ idx: number; when: number; tag: string }>;
      };
      const priorEntries = journal.entries.filter((entry) => entry.idx <= 3);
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
        ["prior-schema-0003-test", lastPrior.when],
      );

      const repo = await client.query<{ id: string }>(
        `INSERT INTO repos (github_id, node_id, owner, name, full_name)
         VALUES (960001, 'R_scale', 'scale-org', 'scale-repo', 'scale-org/scale-repo')
         RETURNING id`,
      );
      const repoId = repo.rows[0]?.id;
      const user = await client.query<{ id: string }>(
        "INSERT INTO users (github_id, login) VALUES (960001, 'scale-user') RETURNING id",
      );
      const userId = user.rows[0]?.id;
      if (repoId === undefined || userId === undefined) throw new Error("Fixture rows missing");

      const legacyIssues = [
        {
          gid: 960011,
          num: 1,
          difficulty: "easy",
          difficultySource: "heuristic",
          rating: 100,
          ratingSource: "heuristic",
          points: 10,
        },
        {
          gid: 960012,
          num: 2,
          difficulty: "hard",
          difficultySource: "manual",
          rating: 3000,
          ratingSource: "heuristic",
          points: 300,
        },
        {
          gid: 960013,
          num: 3,
          difficulty: "hard",
          difficultySource: "heuristic",
          rating: 2400,
          ratingSource: "ai",
          points: 240,
        },
      ];
      for (const row of legacyIssues) {
        await client.query(
          `INSERT INTO issues (
             github_id, node_id, repo_id, number, title, state,
             github_created_at, github_updated_at, difficulty, difficulty_source,
             rating, rating_source, points
           ) VALUES ($1, $2, $3, $4, $5, 'open', now(), now(), $6, $7, $8, $9, $10)`,
          [
            row.gid,
            `I_scale_${row.num}`,
            repoId,
            row.num,
            `Legacy rating ${row.rating}`,
            row.difficulty,
            row.difficultySource,
            row.rating,
            row.ratingSource,
            row.points,
          ],
        );
      }
      const issueId = (
        await client.query<{ id: string }>("SELECT id FROM issues WHERE github_id = 960012")
      ).rows[0]?.id;
      if (issueId === undefined) throw new Error("Legacy issue missing");
      await client.query(
        `INSERT INTO claims (
           user_id, issue_id, difficulty_at_claim, rating_at_claim, points_at_claim, status
         ) VALUES ($1, $2, 'hard', 1200, 120, 'active')`,
        [userId, issueId],
      );

      await migrate(drizzle(client), { migrationsFolder });

      const issues = await client.query<{
        github_id: string;
        rating: number;
        rating_source: string;
        points: number;
        rating_model: string | null;
      }>(
        `SELECT github_id::text AS github_id, rating, rating_source::text AS rating_source,
           points, rating_model
         FROM issues ORDER BY github_id`,
      );
      expect(
        issues.rows.map((row) => ({
          gid: row.github_id,
          rating: row.rating,
          ratingSource: row.rating_source,
          points: row.points,
          model: row.rating_model,
        })),
      ).toEqual([
        { gid: "960011", rating: 500, ratingSource: "heuristic", points: 50, model: null },
        { gid: "960012", rating: 2500, ratingSource: "manual", points: 250, model: null },
        { gid: "960013", rating: 2400, ratingSource: "ai", points: 240, model: null },
      ]);

      const claim = await client.query<{
        difficulty: string | null;
        rating: number;
        points: number;
      }>(
        `SELECT difficulty_at_claim::text AS difficulty, rating_at_claim AS rating,
           points_at_claim AS points FROM claims`,
      );
      expect(claim.rows).toEqual([{ difficulty: "hard", rating: 1200, points: 120 }]);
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
