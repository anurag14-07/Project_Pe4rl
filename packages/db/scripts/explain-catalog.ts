import { fileURLToPath } from "node:url";
import { resolveTestDatabaseUrl } from "@osquest/config";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import * as schema from "../src/schema";

/**
 * Manual EXPLAIN check for the public catalog query on a 100,000-row repos
 * table. Runs ONLY against the integration-test database (TEST_DATABASE_URL,
 * guarded against DATABASE_URL) and resets its public schema, so never point
 * TEST_DATABASE_URL at anything but a disposable database. Not part of
 * `pnpm test`.
 */
const ROW_COUNT = 100_000;
const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

async function main(): Promise<void> {
  const url = resolveTestDatabaseUrl();
  const client = new Client({
    connectionString: url,
    connectionTimeoutMillis: 15_000,
    application_name: "osquest-explain",
  });

  try {
    await client.connect();
  } catch {
    throw new Error(
      "Could not connect to the integration test database. Check TEST_DATABASE_URL or .env.test.local.",
    );
  }

  try {
    // Rebuild the schema from committed migrations so the plan matches production DDL.
    await client.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public");
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder });
    // The migration connection client is the same; keep using `db` for SQL generation.
    const drizzleDb = drizzle(client, { schema });

    console.log(`Seeding ${ROW_COUNT.toLocaleString("en-US")} repos into the test database...`);
    await client.query(`
      INSERT INTO repos (
        id, github_id, node_id, owner, name, full_name, description, summary,
        primary_language, topics, stars, forks, open_issues_count, pushed_at,
        github_created_at, status, review_state, approved_at, listed_at,
        last_synced_at, trending_score
      )
      SELECT
        md5('explain-repo-' || i)::uuid,
        900000000000 + i,
        'R_explain_' || i,
        'explain-org-' || (i % 1000),
        'repo-' || i,
        'explain-org-' || (i % 1000) || '/repo-' || i,
        'Repo ' || i || ' description for catalog benchmarking',
        'Summary ' || i,
        (ARRAY['TypeScript', 'Rust', 'Python', 'Go', 'JavaScript'])[(i % 5) + 1],
        ARRAY[(ARRAY['typescript', 'rust', 'python', 'go', 'javascript'])[(i % 5) + 1], 'open-source'],
        (i * 37) % 50000,
        (i * 7) % 5000,
        i % 100,
        now() - (i % 365) * interval '1 day',
        now() - (500 + (i % 1000)) * interval '1 day',
        CASE WHEN i % 20 = 0 THEN 'hidden'::repo_status ELSE 'listed'::repo_status END,
        CASE WHEN i % 20 = 0 THEN 'pending'::repo_review_state ELSE 'approved'::repo_review_state END,
        CASE WHEN i % 20 = 0 THEN NULL ELSE now() - (i % 100) * interval '1 day' END,
        CASE WHEN i % 20 = 0 THEN NULL ELSE now() - (i % 100) * interval '1 day' END,
        now(),
        ((i * 7919) % 100000)::numeric / 1000
      FROM generate_series(1, ${ROW_COUNT}) AS series(i)
    `);
    await client.query("ANALYZE repos");

    const listed = await client.query<{ listed: string; hidden: string }>(
      "SELECT count(*) FILTER (WHERE review_state = 'approved' AND status = 'listed')::text AS listed, " +
        "count(*) FILTER (WHERE review_state = 'pending')::text AS hidden FROM repos",
    );
    console.log(
      `Rows: ${listed.rows[0]?.listed ?? "?"} approved+listed, ${listed.rows[0]?.hidden ?? "?"} pending candidates`,
    );

    // Exact SQL shape of listRepos() with default input (limit 20 -> LIMIT 21).
    const catalogQuery = drizzleDb
      .select()
      .from(schema.repos)
      .where(and(eq(schema.repos.status, "listed"), eq(schema.repos.reviewState, "approved")))
      .orderBy(
        sql`${schema.repos.trendingScore} desc nulls last`,
        sql`${schema.repos.id} desc nulls last`,
      )
      .limit(21);
    const compiled = catalogQuery.toSQL();

    const explained = await client.query<{ "QUERY PLAN": string }>({
      text: `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${compiled.sql}`,
      values: compiled.params,
    });
    const plan = explained.rows.map((row) => row["QUERY PLAN"]).join("\n");

    console.log("\nSQL:");
    console.log(compiled.sql);
    console.log("\nEXPLAIN (ANALYZE, BUFFERS):");
    console.log(plan);

    if (!plan.includes("repos_review_status_trending_idx")) {
      throw new Error("EXPLAIN did not use repos_review_status_trending_idx");
    }
    if (/Seq Scan on repos/.test(plan)) {
      throw new Error("EXPLAIN fell back to a sequential scan on repos");
    }
    console.log("\nOK: catalog page query uses repos_review_status_trending_idx.");
  } finally {
    await client.end().catch(() => {});
  }
}

try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(
    `EXPLAIN check failed: ${message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]")}`,
  );
  process.exit(1);
}
