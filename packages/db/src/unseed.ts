import { isSameDatabase, resolveDatabaseUrl, resolveTestDatabaseUrl } from "@osquest/config";
import { createDb } from "./client";
import { seededUuid } from "./seed-ids";

function rangeUuids(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => seededUuid(`${prefix}:${index + 1}`));
}

/**
 * Deletes ONLY the deterministic fake-seed rows from the development database.
 * Requires --yes-dev; refuses when the target resolves to the test database.
 * Never prints a URL.
 */
async function main(): Promise<void> {
  if (!process.argv.includes("--yes-dev")) {
    console.error(
      "Refusing to unseed the development database without confirmation. Re-run with --yes-dev (pnpm db:unseed:dev).",
    );
    process.exit(2);
  }
  const url = resolveDatabaseUrl();
  try {
    const testUrl = resolveTestDatabaseUrl();
    if (isSameDatabase(url, testUrl)) {
      console.error("Refusing to unseed: the development target is the test database.");
      process.exit(2);
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("same database")) {
      console.error("Refusing to unseed: the development target is the test database.");
      process.exit(2);
    }
    // No test database configured: nothing to compare against.
  }

  const handle = createDb(url, { max: 2, connectionTimeoutMillis: 15_000 });
  const userIds = rangeUuids("user", 20);
  const repoIds = rangeUuids("repo", 15);
  const issueIds = rangeUuids("issue", 200);
  const claimIds = [...rangeUuids("claim", 60), seededUuid("claim:active-competitor")];
  const submissionIds = rangeUuids("submission", 6);
  const decorationIds = ["common", "rare", "epic", "legendary"].map((rarity) =>
    seededUuid(`decoration:${rarity}`),
  );
  const auditIds = rangeUuids("audit", 3);
  const jobRunIds = ["job:running", "job:succeeded", "job:failed"].map((key) => seededUuid(key));
  const cacheKeys = ["repos:seed-org-1/seed-repo-01", "issues:seed-org-1/seed-repo-01:page=1"];

  const client = await handle.pool.connect();
  try {
    await client.query(`ALTER TABLE "point_events" DISABLE TRIGGER USER`);
    await client.query("BEGIN");
    await client.query("DELETE FROM point_events WHERE user_id = ANY($1::uuid[])", [userIds]);
    await client.query("DELETE FROM user_decorations WHERE user_id = ANY($1::uuid[])", [userIds]);
    await client.query("DELETE FROM claims WHERE id = ANY($1::uuid[])", [claimIds]);
    await client.query("DELETE FROM audit_log WHERE id = ANY($1::uuid[])", [auditIds]);
    await client.query("DELETE FROM submissions WHERE id = ANY($1::uuid[])", [submissionIds]);
    await client.query("DELETE FROM job_runs WHERE id = ANY($1::uuid[])", [jobRunIds]);
    await client.query("DELETE FROM http_cache WHERE cache_key = ANY($1::text[])", [cacheKeys]);
    await client.query("DELETE FROM repo_snapshots WHERE repo_id = ANY($1::uuid[])", [repoIds]);
    await client.query("DELETE FROM repo_maintainers WHERE repo_id = ANY($1::uuid[])", [repoIds]);
    await client.query("DELETE FROM issues WHERE id = ANY($1::uuid[])", [issueIds]);
    await client.query("DELETE FROM repos WHERE id = ANY($1::uuid[])", [repoIds]);
    await client.query("DELETE FROM decorations WHERE id = ANY($1::uuid[])", [decorationIds]);
    await client.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [userIds]);
    await client.query("COMMIT");
    console.log("Unseed complete: removed seed rows from the development database.");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.query(`ALTER TABLE "point_events" ENABLE TRIGGER USER`).catch(() => undefined);
    client.release();
    await handle.close();
  }
}

try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Unseed failed: ${message}`);
  process.exit(1);
}
