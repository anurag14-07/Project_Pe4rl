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
        "user_equipped_frames",
        "user_equipped_badges",
        "user_notifications",
        "admin_messages",
        "analytics_page_views",
        "rate_limit_buckets",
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
        "leaderboard_language",
        "leaderboard_monthly",
      ]);

      const userGamificationColumns = await client.query<{
        column_name: string;
        is_nullable: string;
        column_default: string | null;
      }>(
        `SELECT column_name, is_nullable, column_default FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'users'
           AND column_name IN ('profile_public', 'email_notifications')`,
      );
      expect(
        userGamificationColumns.rows.map((row) => ({
          name: row.column_name,
          nullable: row.is_nullable,
          hasDefault: row.column_default !== null,
        })),
      ).toEqual([{ name: "profile_public", nullable: "NO", hasDefault: true }]);

      const notificationKinds = await client.query<{ enumlabel: string }>(
        `SELECT e.enumlabel
         FROM pg_enum e
         JOIN pg_type t ON t.oid = e.enumtypid
         WHERE t.typname = 'notification_kind'
         ORDER BY e.enumsortorder`,
      );
      expect(notificationKinds.rows.map((row) => row.enumlabel)).toEqual([
        "points_awarded",
        "decoration_unlocked",
        "welcome",
        "admin_message",
      ]);
      const submissionFormColumns = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'submissions'
           AND column_name IN ('project_name', 'wanted_support', 'decision_message')
         ORDER BY column_name`,
      );
      expect(submissionFormColumns.rows.map((row) => row.column_name)).toEqual([
        "decision_message",
        "project_name",
        "wanted_support",
      ]);
      const adminAudienceValues = await client.query<{ enumlabel: string }>(
        `SELECT e.enumlabel
         FROM pg_enum e
         JOIN pg_type t ON t.oid = e.enumtypid
         WHERE t.typname = 'admin_message_audience'
         ORDER BY e.enumsortorder`,
      );
      expect(adminAudienceValues.rows.map((row) => row.enumlabel)).toEqual(["all", "user"]);
      const submissionNotifyTrigger = await client.query(
        "SELECT 1 FROM pg_trigger WHERE tgname = 'submissions_notify_queued'",
      );
      expect(submissionNotifyTrigger.rows).toHaveLength(1);

      const leaderboardColumns = await client.query<{ column_name: string }>(
        `SELECT attname AS column_name FROM pg_attribute
         WHERE attrelid = 'leaderboard_all_time'::regclass AND attnum > 0 AND NOT attisdropped`,
      );
      expect(leaderboardColumns.rows.map((row) => row.column_name)).toContain("reached_at");
      const equippedTriggers = await client.query<{ tgname: string }>(
        `SELECT tgname FROM pg_trigger WHERE tgname IN (
           'user_equipped_frames_set_updated_at',
           'user_equipped_badges_set_updated_at',
           'rate_limit_buckets_set_updated_at'
         ) ORDER BY tgname`,
      );
      expect(equippedTriggers.rows.map((row) => row.tgname)).toEqual([
        "rate_limit_buckets_set_updated_at",
        "user_equipped_badges_set_updated_at",
        "user_equipped_frames_set_updated_at",
      ]);

      const deletedAtColumn = await client.query<{ is_nullable: string; data_type: string }>(
        `SELECT is_nullable, data_type FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'users'
           AND column_name = 'deleted_at'`,
      );
      expect(deletedAtColumn.rows).toEqual([
        { is_nullable: "YES", data_type: "timestamp with time zone" },
      ]);

      await client.query(
        "INSERT INTO rate_limit_buckets (bucket_key, hit_count) VALUES ('migration:test', 1)",
      );
      await client.query(
        "UPDATE rate_limit_buckets SET hit_count = 2 WHERE bucket_key = 'migration:test'",
      );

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

  it("backfills repo approval and rating state when upgrading from 0004", async () => {
    const client = new Client({ connectionString: resolveSafeTestDatabaseUrl() });
    await client.connect();
    try {
      await resetToEmptySchema(client);

      const journalRaw = await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8");
      const journal = JSON.parse(journalRaw) as {
        entries: Array<{ idx: number; when: number; tag: string }>;
      };
      const priorEntries = journal.entries.filter((entry) => entry.idx <= 4);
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
        ["prior-schema-0004-test", lastPrior.when],
      );

      const listedAt = new Date("2026-02-01T00:00:00.000Z");
      const removedListedAt = new Date("2026-03-01T00:00:00.000Z");
      await client.query(
        `INSERT INTO repos (github_id, node_id, owner, name, full_name, status, listed_at)
         VALUES
           (950001, 'R_old_listed', 'old-org', 'old-listed', 'old-org/old-listed', 'listed', $1),
           (950002, 'R_old_hidden', 'old-org', 'old-hidden', 'old-org/old-hidden', 'hidden', NULL),
           (950003, 'R_old_removed', 'old-org', 'old-removed', 'old-org/old-removed', 'removed', $2)`,
        [listedAt, removedListedAt],
      );
      const listedId = (
        await client.query<{ id: string }>("SELECT id FROM repos WHERE github_id = 950001")
      ).rows[0]?.id;
      if (listedId === undefined) throw new Error("Listed fixture repo missing");
      await client.query(
        `INSERT INTO issues (
           github_id, node_id, repo_id, number, title, state,
           github_created_at, github_updated_at, rating, rating_source, points
         ) VALUES (950011, 'I_old_issue', $1, 1, 'Legacy issue', 'open',
           now(), now(), 600, 'heuristic', 60)`,
        [listedId],
      );
      const legacyUser = await client.query<{ id: string }>(
        "INSERT INTO users (github_id, login) VALUES (950099, 'legacy-claimer') RETURNING id",
      );
      const legacyUserId = legacyUser.rows[0]?.id;
      const legacyIssueId = (
        await client.query<{ id: string }>("SELECT id FROM issues WHERE github_id = 950011")
      ).rows[0]?.id;
      if (legacyUserId === undefined || legacyIssueId === undefined) {
        throw new Error("Legacy claim fixtures missing");
      }
      await client.query(
        `INSERT INTO claims (user_id, issue_id, rating_at_claim, points_at_claim, status)
         VALUES ($1, $2, 600, 60, 'active')`,
        [legacyUserId, legacyIssueId],
      );

      await migrate(drizzle(client), { migrationsFolder });

      const upgraded = await client.query<{
        github_id: string;
        status: string;
        review_state: string;
        approved_at: Date | null;
        approved_by: string | null;
        reviewed_by: string | null;
        quality_gate_status: string;
        discovery_evidence: Record<string, unknown>;
      }>(
        `SELECT github_id::text AS github_id, status::text AS status,
           review_state::text AS review_state, approved_at, approved_by,
           reviewed_by, quality_gate_status::text AS quality_gate_status,
           discovery_evidence
         FROM repos ORDER BY github_id`,
      );
      expect(
        upgraded.rows.map((row) => ({
          gid: row.github_id,
          status: row.status,
          reviewState: row.review_state,
          approvedAt: row.approved_at?.toISOString() ?? null,
          approvedBy: row.approved_by,
          reviewedBy: row.reviewed_by,
          qualityGate: row.quality_gate_status,
          evidence: row.discovery_evidence,
        })),
      ).toEqual([
        {
          gid: "950001",
          status: "listed",
          reviewState: "approved",
          approvedAt: listedAt.toISOString(),
          approvedBy: null,
          reviewedBy: null,
          qualityGate: "unknown",
          evidence: {},
        },
        {
          gid: "950002",
          status: "hidden",
          reviewState: "pending",
          approvedAt: null,
          approvedBy: null,
          reviewedBy: null,
          qualityGate: "unknown",
          evidence: {},
        },
        {
          gid: "950003",
          status: "removed",
          reviewState: "approved",
          approvedAt: removedListedAt.toISOString(),
          approvedBy: null,
          reviewedBy: null,
          qualityGate: "unknown",
          evidence: {},
        },
      ]);

      const issueState = await client.query<{ rating_state: string }>(
        "SELECT rating_state::text AS rating_state FROM issues WHERE github_id = 950011",
      );
      expect(issueState.rows).toEqual([{ rating_state: "rated" }]);

      const indexes = await client.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public'
           AND indexname IN (
             'repo_ingestion_queue_pending_idx',
             'issues_rating_state_idx',
             'repos_review_status_trending_idx',
             'repos_review_state_pushed_idx'
           ) ORDER BY indexname`,
      );
      expect(indexes.rows.map((row) => row.indexname)).toEqual([
        "issues_rating_state_idx",
        "repo_ingestion_queue_pending_idx",
        "repos_review_state_pushed_idx",
        "repos_review_status_trending_idx",
      ]);

      const queueTable = await client.query(
        "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'repo_ingestion_queue'",
      );
      expect(queueTable.rows).toHaveLength(1);

      const upgradedClaim = await client.query<{
        status_reason: string | null;
        resolved_pr_url: string | null;
        resolved_pr_number: number | null;
      }>(
        `SELECT status_reason, resolved_pr_url, resolved_pr_number
         FROM claims WHERE user_id = $1 AND issue_id = $2`,
        [legacyUserId, legacyIssueId],
      );
      expect(upgradedClaim.rows).toEqual([
        { status_reason: null, resolved_pr_url: null, resolved_pr_number: null },
      ]);

      const upgradedUser = await client.query<{
        claims_checked_at: Date | null;
        abuse_flagged_at: Date | null;
        abuse_flag_reason: string | null;
      }>(
        `SELECT claims_checked_at, abuse_flagged_at, abuse_flag_reason
         FROM users WHERE id = $1`,
        [legacyUserId],
      );
      expect(upgradedUser.rows).toEqual([
        { claims_checked_at: null, abuse_flagged_at: null, abuse_flag_reason: null },
      ]);

      const claimVerificationIndexes = await client.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public'
           AND indexname IN (
             'claims_user_claimed_at_idx',
             'claims_status_claimed_at_idx',
             'claims_status_updated_at_idx',
             'users_claims_checked_at_idx'
           ) ORDER BY indexname`,
      );
      expect(claimVerificationIndexes.rows.map((row) => row.indexname)).toEqual([
        "claims_status_claimed_at_idx",
        "claims_status_updated_at_idx",
        "claims_user_claimed_at_idx",
        "users_claims_checked_at_idx",
      ]);

      let abuseFlagViolation: unknown;
      try {
        await client.query("UPDATE users SET abuse_flag_reason = 'burst' WHERE id = $1", [
          legacyUserId,
        ]);
      } catch (error) {
        abuseFlagViolation = error;
      }
      expect(errorCode(abuseFlagViolation)).toBe("23514");

      let violation: unknown;
      try {
        await client.query(
          "UPDATE repos SET review_state = 'pending', approved_at = NULL WHERE github_id = 950001",
        );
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

  it("adds 0009 tombstones/rate-limit buckets when upgrading from 0008 without touching users", async () => {
    const client = new Client({ connectionString: resolveSafeTestDatabaseUrl() });
    await client.connect();
    try {
      await resetToEmptySchema(client);

      const journalRaw = await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8");
      const journal = JSON.parse(journalRaw) as {
        entries: Array<{ idx: number; when: number; tag: string }>;
      };
      const priorEntries = journal.entries.filter((entry) => entry.idx <= 8);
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
        ["prior-schema-0008-test", lastPrior.when],
      );
      const before = await client.query<{ id: string; login: string; created_at: Date }>(
        "INSERT INTO users (github_id, login, name) VALUES (940001, 'pre-0009', 'Pre 0009') RETURNING id, login, created_at",
      );
      const beforeUser = before.rows[0];
      if (beforeUser === undefined) throw new Error("0009 upgrade fixture missing");

      await migrate(drizzle(client), { migrationsFolder });

      const after = await client.query<{
        login: string;
        name: string | null;
        github_id: string;
        deleted_at: Date | null;
      }>("SELECT login, name, github_id::text AS github_id, deleted_at FROM users WHERE id = $1", [
        beforeUser.id,
      ]);
      expect(after.rows).toEqual([
        {
          login: beforeUser.login,
          name: "Pre 0009",
          github_id: "940001",
          deleted_at: null,
        },
      ]);
      const bucket = await client.query<{ bucket_key: string }>(
        "SELECT bucket_key FROM rate_limit_buckets",
      );
      expect(bucket.rows).toEqual([]);

      let badBucket: unknown;
      try {
        await client.query(
          "INSERT INTO rate_limit_buckets (bucket_key, hit_count) VALUES ('bad', 0)",
        );
      } catch (error) {
        badBucket = error;
      }
      expect(errorCode(badBucket)).toBe("23514");
    } finally {
      try {
        await resetToEmptySchema(client);
        await migrate(drizzle(client), { migrationsFolder });
      } finally {
        await client.end();
      }
    }
  });

  it("installs the discovery notify trigger when upgrading from 0011", async () => {
    const client = new Client({ connectionString: resolveSafeTestDatabaseUrl() });
    await client.connect();
    try {
      await resetToEmptySchema(client);

      const journalRaw = await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8");
      const journal = JSON.parse(journalRaw) as {
        entries: Array<{ idx: number; when: number; tag: string }>;
      };
      const priorEntries = journal.entries.filter((entry) => entry.idx <= 11);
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
        ["prior-schema-0011-test", lastPrior.when],
      );

      const beforeTrigger = await client.query(
        "SELECT 1 FROM pg_trigger WHERE tgname = 'repo_discovery_requests_notify_queued'",
      );
      expect(beforeTrigger.rows).toEqual([]);

      await migrate(drizzle(client), { migrationsFolder });

      const trigger = await client.query<{
        tgname: string;
        tgenabled: string;
        proname: string;
        tgtype: number;
      }>(
        `SELECT t.tgname, t.tgenabled, p.proname, t.tgtype
         FROM pg_trigger t
         JOIN pg_proc p ON p.oid = t.tgfoid
         WHERE t.tgname = 'repo_discovery_requests_notify_queued'`,
      );
      expect(trigger.rows).toEqual([
        {
          tgname: "repo_discovery_requests_notify_queued",
          tgenabled: "O",
          proname: "notify_repo_discovery_request_queued",
          // AFTER INSERT FOR EACH ROW: 4 + 1 = 5
          tgtype: 5,
        },
      ]);

      const grants = await client.query<{
        web_exec: boolean;
        worker_exec: boolean;
        public_exec: boolean;
      }>(
        `SELECT
           has_function_privilege('osquest_web', 'public.notify_repo_discovery_request_queued()', 'EXECUTE') AS web_exec,
           has_function_privilege('osquest_worker', 'public.notify_repo_discovery_request_queued()', 'EXECUTE') AS worker_exec,
           EXISTS (
             SELECT 1
             FROM pg_proc p
             CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
             WHERE p.proname = 'notify_repo_discovery_request_queued'
               AND p.pronamespace = 'public'::regnamespace
               AND acl.grantee = 0
               AND acl.privilege_type = 'EXECUTE'
           ) AS public_exec`,
      );
      expect(grants.rows).toEqual([{ web_exec: true, worker_exec: true, public_exec: false }]);

      const body = await client.query<{ def: string }>(
        "SELECT pg_get_functiondef('public.notify_repo_discovery_request_queued()'::regprocedure) AS def",
      );
      expect(body.rows[0]?.def).toContain(
        "pg_notify('repo_discovery_request_queued', NEW.id::text)",
      );
    } finally {
      try {
        await resetToEmptySchema(client);
        await migrate(drizzle(client), { migrationsFolder });
      } finally {
        await client.end();
      }
    }
  });

  it("adds admin messages, submission form fields and the queued-submission trigger when upgrading from 0013", async () => {
    const client = new Client({ connectionString: resolveSafeTestDatabaseUrl() });
    await client.connect();
    try {
      await resetToEmptySchema(client);

      const journalRaw = await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8");
      const journal = JSON.parse(journalRaw) as {
        entries: Array<{ idx: number; when: number; tag: string }>;
      };
      const priorEntries = journal.entries.filter((entry) => entry.idx <= 13);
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
        ["prior-schema-0013-test", lastPrior.when],
      );

      const legacyUser = await client.query<{ id: string }>(
        "INSERT INTO users (github_id, login) VALUES (930001, 'pre-0014') RETURNING id",
      );
      const userId = legacyUser.rows[0]?.id;
      if (userId === undefined) throw new Error("0014 upgrade fixture missing");
      const legacySubmission = await client.query<{ id: string }>(
        `INSERT INTO submissions (submitted_by, repo_url, owner, name, pitch)
         VALUES ($1, 'https://github.com/pre-0014/legacy-repo', 'pre-0014', 'legacy-repo', 'Submitted before 0014')
         RETURNING id`,
        [userId],
      );
      const submissionId = legacySubmission.rows[0]?.id;
      if (submissionId === undefined) throw new Error("0014 legacy submission missing");

      const beforeTable = await client.query(
        "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'admin_messages'",
      );
      expect(beforeTable.rows).toEqual([]);
      const beforeTrigger = await client.query(
        "SELECT 1 FROM pg_trigger WHERE tgname = 'submissions_notify_queued'",
      );
      expect(beforeTrigger.rows).toEqual([]);

      await migrate(drizzle(client), { migrationsFolder });

      const upgraded = await client.query<{
        project_name: string | null;
        wanted_support: string | null;
        decision_message: string | null;
      }>(
        "SELECT project_name, wanted_support, decision_message FROM submissions WHERE id = $1::uuid",
        [submissionId],
      );
      expect(upgraded.rows).toEqual([
        { project_name: null, wanted_support: null, decision_message: null },
      ]);

      let badDecision: unknown;
      try {
        await client.query("UPDATE submissions SET decision_message = '   ' WHERE id = $1::uuid", [
          submissionId,
        ]);
      } catch (error) {
        badDecision = error;
      }
      expect(errorCode(badDecision)).toBe("23514");

      const messageRow = await client.query<{ id: string }>(
        `INSERT INTO admin_messages (sent_by, audience, body)
         VALUES ($1, 'all', 'Hello members') RETURNING id`,
        [userId],
      );
      expect(messageRow.rows).toHaveLength(1);

      let invalidAudience: unknown;
      try {
        await client.query(
          "INSERT INTO admin_messages (sent_by, audience, target_user_id, body) VALUES ($1, 'user', NULL, 'Missing target')",
          [userId],
        );
      } catch (error) {
        invalidAudience = error;
      }
      expect(errorCode(invalidAudience)).toBe("23514");

      const trigger = await client.query<{
        tgname: string;
        tgenabled: string;
        proname: string;
        tgtype: number;
      }>(
        `SELECT t.tgname, t.tgenabled, p.proname, t.tgtype
         FROM pg_trigger t
         JOIN pg_proc p ON p.oid = t.tgfoid
         WHERE t.tgname = 'submissions_notify_queued'`,
      );
      expect(trigger.rows).toEqual([
        {
          tgname: "submissions_notify_queued",
          tgenabled: "O",
          proname: "notify_submission_queued",
          // AFTER INSERT FOR EACH ROW: 4 + 1 = 5
          tgtype: 5,
        },
      ]);

      const grants = await client.query<{
        web_exec: boolean;
        worker_exec: boolean;
        public_exec: boolean;
      }>(
        `SELECT
           has_function_privilege('osquest_web', 'public.notify_submission_queued()', 'EXECUTE') AS web_exec,
           has_function_privilege('osquest_worker', 'public.notify_submission_queued()', 'EXECUTE') AS worker_exec,
           EXISTS (
             SELECT 1
             FROM pg_proc p
             CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
             WHERE p.proname = 'notify_submission_queued'
               AND p.pronamespace = 'public'::regnamespace
               AND acl.grantee = 0
               AND acl.privilege_type = 'EXECUTE'
           ) AS public_exec`,
      );
      expect(grants.rows).toEqual([{ web_exec: true, worker_exec: true, public_exec: false }]);

      const body = await client.query<{ def: string }>(
        "SELECT pg_get_functiondef('public.notify_submission_queued()'::regprocedure) AS def",
      );
      expect(body.rows[0]?.def).toContain("pg_notify('submission_queued', NEW.id::text)");

      const tablePrivileges = await client.query<{
        web_insert: boolean;
        web_update: boolean;
        web_delete: boolean;
        worker_insert: boolean;
        worker_update: boolean;
        worker_delete: boolean;
        web_notify_insert: boolean;
      }>(
        `SELECT
           has_table_privilege('osquest_web', 'public.admin_messages', 'INSERT') AS web_insert,
           has_table_privilege('osquest_web', 'public.admin_messages', 'UPDATE') AS web_update,
           has_table_privilege('osquest_web', 'public.admin_messages', 'DELETE') AS web_delete,
           has_table_privilege('osquest_worker', 'public.admin_messages', 'INSERT') AS worker_insert,
           has_table_privilege('osquest_worker', 'public.admin_messages', 'UPDATE') AS worker_update,
           has_table_privilege('osquest_worker', 'public.admin_messages', 'DELETE') AS worker_delete,
           has_table_privilege('osquest_web', 'public.user_notifications', 'INSERT') AS web_notify_insert`,
      );
      expect(tablePrivileges.rows).toEqual([
        {
          web_insert: true,
          web_update: false,
          web_delete: false,
          worker_insert: false,
          worker_update: false,
          worker_delete: false,
          web_notify_insert: true,
        },
      ]);

      const analyticsPrivileges = await client.query<{
        web_select: boolean;
        web_insert: boolean;
        web_update: boolean;
        web_delete: boolean;
        worker_select: boolean;
        worker_insert: boolean;
        worker_update: boolean;
        worker_delete: boolean;
      }>(
        `SELECT
           has_table_privilege('osquest_web', 'public.analytics_page_views', 'SELECT') AS web_select,
           has_table_privilege('osquest_web', 'public.analytics_page_views', 'INSERT') AS web_insert,
           has_table_privilege('osquest_web', 'public.analytics_page_views', 'UPDATE') AS web_update,
           has_table_privilege('osquest_web', 'public.analytics_page_views', 'DELETE') AS web_delete,
           has_table_privilege('osquest_worker', 'public.analytics_page_views', 'SELECT') AS worker_select,
           has_table_privilege('osquest_worker', 'public.analytics_page_views', 'INSERT') AS worker_insert,
           has_table_privilege('osquest_worker', 'public.analytics_page_views', 'UPDATE') AS worker_update,
           has_table_privilege('osquest_worker', 'public.analytics_page_views', 'DELETE') AS worker_delete`,
      );
      expect(analyticsPrivileges.rows).toEqual([
        {
          web_select: true,
          web_insert: true,
          web_update: false,
          web_delete: false,
          worker_select: true,
          worker_insert: false,
          worker_update: false,
          worker_delete: false,
        },
      ]);

      const analyticsColumns = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'analytics_page_views'
         ORDER BY ordinal_position`,
      );
      expect(analyticsColumns.rows.map((row) => row.column_name)).toEqual([
        "id",
        "path",
        "visitor_hash",
        "created_at",
      ]);

      await expect(
        client.query(
          "INSERT INTO analytics_page_views (path, visitor_hash) VALUES ('no-leading-slash', $1)",
          ["a".repeat(64)],
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        client.query(
          "INSERT INTO analytics_page_views (path, visitor_hash) VALUES ('/', 'raw-ip')",
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await client.query("INSERT INTO analytics_page_views (path, visitor_hash) VALUES ('/', $1)", [
        "b".repeat(64),
      ]);
      const analyticsCount = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM analytics_page_views",
      );
      expect(analyticsCount.rows).toEqual([{ n: 1 }]);
    } finally {
      try {
        await resetToEmptySchema(client);
        await migrate(drizzle(client), { migrationsFolder });
      } finally {
        await client.end();
      }
    }
  });

  it("restricts web and worker database roles to least privilege", async () => {
    const client = new Client({ connectionString: resolveSafeTestDatabaseUrl() });
    await client.connect();

    async function deniedAs(
      role: "osquest_web" | "osquest_worker",
      text: string,
      params: unknown[] = [],
    ): Promise<void> {
      await client.query("BEGIN");
      try {
        await client.query(`SET LOCAL ROLE ${role}`);
        let failure: unknown;
        try {
          await client.query(text, params);
        } catch (error) {
          failure = error;
        }
        expect(errorCode(failure)).toBe("42501");
      } finally {
        await client.query("ROLLBACK");
      }
    }

    try {
      await resetToEmptySchema(client);
      await migrate(drizzle(client), { migrationsFolder });

      const roles = await client.query<{
        rolname: string;
        rolsuper: boolean;
        rolcanlogin: boolean;
        rolcreatedb: boolean;
        rolcreaterole: boolean;
        rolbypassrls: boolean;
      }>(
        `SELECT rolname, rolsuper, rolcanlogin, rolcreatedb, rolcreaterole, rolbypassrls
         FROM pg_roles WHERE rolname IN ('osquest_web', 'osquest_worker') ORDER BY rolname`,
      );
      expect(roles.rows).toEqual([
        {
          rolname: "osquest_web",
          rolsuper: false,
          rolcanlogin: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolbypassrls: false,
        },
        {
          rolname: "osquest_worker",
          rolsuper: false,
          rolcanlogin: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolbypassrls: false,
        },
      ]);

      const privilege = await client.query<{
        web_select: boolean;
        web_insert: boolean;
        web_update: boolean;
        web_delete: boolean;
        web_issues_insert: boolean;
        worker_select: boolean;
        worker_insert: boolean;
        worker_update: boolean;
        worker_delete: boolean;
        worker_users_insert: boolean;
      }>(
        `SELECT
           has_table_privilege('osquest_web', 'public.point_events', 'SELECT') AS web_select,
           has_table_privilege('osquest_web', 'public.point_events', 'INSERT') AS web_insert,
           has_table_privilege('osquest_web', 'public.point_events', 'UPDATE') AS web_update,
           has_table_privilege('osquest_web', 'public.point_events', 'DELETE') AS web_delete,
           has_table_privilege('osquest_web', 'public.issues', 'INSERT') AS web_issues_insert,
           has_table_privilege('osquest_worker', 'public.point_events', 'SELECT') AS worker_select,
           has_table_privilege('osquest_worker', 'public.point_events', 'INSERT') AS worker_insert,
           has_table_privilege('osquest_worker', 'public.point_events', 'UPDATE') AS worker_update,
           has_table_privilege('osquest_worker', 'public.point_events', 'DELETE') AS worker_delete,
           has_table_privilege('osquest_worker', 'public.users', 'INSERT') AS worker_users_insert`,
      );
      expect(privilege.rows).toEqual([
        {
          web_select: true,
          web_insert: false,
          web_update: false,
          web_delete: false,
          web_issues_insert: false,
          worker_select: true,
          worker_insert: true,
          worker_update: false,
          worker_delete: false,
          worker_users_insert: false,
        },
      ]);

      const discoveryPrivilege = await client.query<{
        web_req_select: boolean;
        web_req_insert: boolean;
        web_req_update: boolean;
        web_req_delete: boolean;
        web_item_select: boolean;
        web_item_insert: boolean;
        web_item_update: boolean;
        web_item_delete: boolean;
        worker_req_select: boolean;
        worker_req_insert: boolean;
        worker_req_update: boolean;
        worker_req_delete: boolean;
        worker_item_select: boolean;
        worker_item_insert: boolean;
        worker_item_update: boolean;
        worker_item_delete: boolean;
      }>(
        `SELECT
           has_table_privilege('osquest_web', 'public.repo_discovery_requests', 'SELECT') AS web_req_select,
           has_table_privilege('osquest_web', 'public.repo_discovery_requests', 'INSERT') AS web_req_insert,
           has_table_privilege('osquest_web', 'public.repo_discovery_requests', 'UPDATE') AS web_req_update,
           has_table_privilege('osquest_web', 'public.repo_discovery_requests', 'DELETE') AS web_req_delete,
           has_table_privilege('osquest_web', 'public.repo_discovery_request_items', 'SELECT') AS web_item_select,
           has_table_privilege('osquest_web', 'public.repo_discovery_request_items', 'INSERT') AS web_item_insert,
           has_table_privilege('osquest_web', 'public.repo_discovery_request_items', 'UPDATE') AS web_item_update,
           has_table_privilege('osquest_web', 'public.repo_discovery_request_items', 'DELETE') AS web_item_delete,
           has_table_privilege('osquest_worker', 'public.repo_discovery_requests', 'SELECT') AS worker_req_select,
           has_table_privilege('osquest_worker', 'public.repo_discovery_requests', 'INSERT') AS worker_req_insert,
           has_table_privilege('osquest_worker', 'public.repo_discovery_requests', 'UPDATE') AS worker_req_update,
           has_table_privilege('osquest_worker', 'public.repo_discovery_requests', 'DELETE') AS worker_req_delete,
           has_table_privilege('osquest_worker', 'public.repo_discovery_request_items', 'SELECT') AS worker_item_select,
           has_table_privilege('osquest_worker', 'public.repo_discovery_request_items', 'INSERT') AS worker_item_insert,
           has_table_privilege('osquest_worker', 'public.repo_discovery_request_items', 'UPDATE') AS worker_item_update,
           has_table_privilege('osquest_worker', 'public.repo_discovery_request_items', 'DELETE') AS worker_item_delete`,
      );
      expect(discoveryPrivilege.rows).toEqual([
        {
          web_req_select: true,
          web_req_insert: true,
          web_req_update: false,
          web_req_delete: false,
          web_item_select: true,
          web_item_insert: false,
          web_item_update: false,
          web_item_delete: false,
          worker_req_select: true,
          worker_req_insert: false,
          worker_req_update: true,
          worker_req_delete: false,
          worker_item_select: true,
          worker_item_insert: true,
          worker_item_update: false,
          worker_item_delete: false,
        },
      ]);

      const discoveryTrigger = await client.query(
        `SELECT 1 FROM pg_trigger WHERE tgname = 'repo_discovery_requests_set_updated_at'`,
      );
      expect(discoveryTrigger.rows).toHaveLength(1);

      const matviewOwners = await client.query<{ matviewname: string; owner: string }>(
        `SELECT c.relname AS matviewname, pg_get_userbyid(c.relowner) AS owner
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'm'
         ORDER BY c.relname`,
      );
      expect(matviewOwners.rows).toEqual([
        { matviewname: "leaderboard_all_time", owner: "osquest_worker" },
        { matviewname: "leaderboard_language", owner: "osquest_worker" },
        { matviewname: "leaderboard_monthly", owner: "osquest_worker" },
      ]);

      const pgbossSchema = await client.query<{ owner: string }>(
        `SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = 'pgboss'`,
      );
      expect(pgbossSchema.rows).toEqual([{ owner: "osquest_worker" }]);

      const seeded = await client.query<{ id: string }>(
        "INSERT INTO users (github_id, login) VALUES (990001, 'role-test-user') RETURNING id",
      );
      const userId = seeded.rows[0]?.id;
      if (userId === undefined) throw new Error("Role test fixture missing");
      const ledgerSql =
        "INSERT INTO point_events (user_id, pr_node_id, pr_url, points, reason) VALUES ($1, 'PR_role_test', 'https://github.com/example/repo/pull/1', 10, 'merged_pr')";

      // Web role: read access and its own writes work; ledger and worker tables are read-only.
      await client.query("BEGIN");
      try {
        await client.query("SET LOCAL ROLE osquest_web");
        const ledger = await client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM point_events",
        );
        expect(ledger.rows).toEqual([{ count: "0" }]);
        const boards = await client.query("SELECT total_points FROM leaderboard_all_time LIMIT 1");
        expect(boards.rows).toEqual([]);
        await client.query("UPDATE users SET profile_public = false WHERE id = $1::uuid", [userId]);
        await client.query(
          "INSERT INTO rate_limit_buckets (bucket_key, window_started_at, hit_count) VALUES ('role:test', now(), 1) ON CONFLICT (bucket_key) DO UPDATE SET hit_count = rate_limit_buckets.hit_count + 1",
        );
        await client.query("INSERT INTO repo_discovery_requests (requested_by) VALUES ($1::uuid)", [
          userId,
        ]);
      } finally {
        await client.query("ROLLBACK");
      }
      await deniedAs("osquest_web", ledgerSql, [userId]);
      await deniedAs("osquest_web", "UPDATE point_events SET points = 1 WHERE true");
      await deniedAs("osquest_web", "DELETE FROM point_events WHERE true");
      await deniedAs(
        "osquest_web",
        `INSERT INTO issues (
           github_id, node_id, repo_id, number, title, state,
           github_created_at, github_updated_at, rating, points
         ) VALUES (990011, 'I_role_denied', gen_random_uuid(), 1, 'denied', 'open', now(), now(), 600, 60)`,
      );
      await deniedAs("osquest_web", "DELETE FROM users WHERE id = $1::uuid", [userId]);
      await deniedAs("osquest_web", "UPDATE repo_discovery_requests SET stats = '{}'::jsonb");
      await deniedAs("osquest_web", "DELETE FROM repo_discovery_requests WHERE true");
      await deniedAs(
        "osquest_web",
        "INSERT INTO repo_discovery_request_items (request_id, repo_id, position) VALUES (gen_random_uuid(), gen_random_uuid(), 1)",
      );

      // Worker role: can append to the ledger and refresh matviews; cannot mutate the ledger.
      const pendingRequest = await client.query<{ id: string }>(
        "INSERT INTO repo_discovery_requests (requested_by) VALUES ($1::uuid) RETURNING id",
        [userId],
      );
      const pendingRequestId = pendingRequest.rows[0]?.id;
      if (pendingRequestId === undefined) throw new Error("Role test request fixture missing");
      await client.query("BEGIN");
      try {
        await client.query("SET LOCAL ROLE osquest_worker");
        await client.query(ledgerSql, [userId]);
        const inserted = await client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM point_events",
        );
        expect(inserted.rows).toEqual([{ count: "1" }]);
        await client.query("UPDATE users SET claims_checked_at = now() WHERE id = $1::uuid", [
          userId,
        ]);
        await client.query(
          "UPDATE repo_discovery_requests SET status = 'running', started_at = now() WHERE id = $1::uuid",
          [pendingRequestId],
        );
      } finally {
        await client.query("ROLLBACK");
      }
      await deniedAs("osquest_worker", "UPDATE point_events SET points = 1 WHERE true");
      await deniedAs("osquest_worker", "DELETE FROM point_events WHERE true");
      await deniedAs(
        "osquest_worker",
        "INSERT INTO users (github_id, login) VALUES (990002, 'worker-denied')",
      );
      await deniedAs(
        "osquest_worker",
        "INSERT INTO repo_discovery_requests (requested_by) VALUES ($1::uuid)",
        [userId],
      );
      await deniedAs("osquest_worker", "DELETE FROM repo_discovery_requests WHERE true");
      await deniedAs(
        "osquest_worker",
        "UPDATE repo_discovery_request_items SET position = position WHERE true",
      );
      await deniedAs("osquest_worker", "DELETE FROM repo_discovery_request_items WHERE true");

      await client.query("SET ROLE osquest_worker");
      try {
        await client.query("REFRESH MATERIALIZED VIEW CONCURRENTLY leaderboard_all_time");
        await client.query("REFRESH MATERIALIZED VIEW CONCURRENTLY leaderboard_monthly");
        await client.query("REFRESH MATERIALIZED VIEW CONCURRENTLY leaderboard_language");
      } finally {
        await client.query("RESET ROLE");
      }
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
