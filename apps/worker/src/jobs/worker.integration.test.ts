import { trendingScore } from "@osquest/core";
import type { DatabaseHandle } from "@osquest/db";
import {
  openTestDatabase,
  resetTestData,
  resolveSafeTestDatabaseUrl,
} from "@osquest/db/test-support";
import type { PgBoss } from "pg-boss";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPgBoss, registerBoss } from "../boss";
import { RateLimitedSignal } from "../github-port";
import { createRuntime } from "../runtime";
import {
  getRepoByFullName,
  getRepoById,
  listDueRepos,
  type RepoRow,
  upsertRepoFacts,
} from "../store";
import {
  FakeGitHub,
  fileEntry,
  makeContributor,
  makeIssueFacts,
  makeRepoFacts,
  notFoundCallError,
  rateLimitedSignal,
} from "../testing/fake-github";
import { utcDay } from "./snapshot-stars";

let hasTestDb = true;
try {
  resolveSafeTestDatabaseUrl();
} catch {
  hasTestDb = false;
}

const NOW = new Date("2026-12-17T12:00:00Z");

function okFetch(): typeof fetch {
  return (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch;
}

export function makeHarness(handle: DatabaseHandle, fake: FakeGitHub, boss: PgBoss | null = null) {
  const logger = pino({ level: "silent" });
  return createRuntime({
    pool: handle.pool,
    db: handle.db,
    github: fake,
    logger,
    boss,
    now: () => new Date(NOW),
    fetchFn: okFetch(),
    siteUrl: "http://localhost:3000",
    revalidateSecret: "test-revalidate-secret-0123456789",
    isDev: true,
  });
}

async function seedRepo(
  handle: DatabaseHandle,
  overrides: Parameters<typeof makeRepoFacts>[0] & {
    status?: "listed" | "hidden" | "removed";
    lastSyncedAt?: Date | null;
    summary?: string | null;
  },
): Promise<RepoRow> {
  const { status = "listed", lastSyncedAt, summary, ...factsOverrides } = overrides;
  const facts = makeRepoFacts(factsOverrides);
  const { row } = await upsertRepoFacts(handle.pool, facts, { insertStatus: status });
  await handle.pool.query("UPDATE repos SET last_synced_at = $2, summary = $3 WHERE id = $1", [
    row.id,
    lastSyncedAt ?? null,
    summary ?? null,
  ]);
  const seeded = await getRepoById(handle.pool, row.id);
  if (seeded === null) throw new Error("seed failed");
  return seeded;
}

async function appState(handle: DatabaseHandle): Promise<unknown> {
  const repos = await handle.pool.query(
    `SELECT github_id::text AS gid, node_id, owner::text AS owner, name::text AS name,
       full_name::text AS full_name, description, summary, primary_language, topics,
       license_spdx, stars, forks, open_issues_count, pushed_at, github_created_at,
       default_branch, is_archived, is_fork, status::text AS status, review_state::text AS review_state,
       approved_by, approved_at, reviewed_by, reviewed_at, review_reason, review_deferred_until,
       discovery_evidence, quality_gate_status::text AS quality_gate_status,
       listed_at, last_synced_at, trending_score::text AS trending
     FROM repos ORDER BY github_id`,
  );
  const issues = await handle.pool.query(
    `SELECT github_id::text AS gid, number, title, state::text AS state, labels, comments_count,
       rating, rating_source::text AS rating_source, rating_state::text AS rating_state,
       rating_reasons, points
     FROM issues ORDER BY github_id`,
  );
  const maintainers = await handle.pool.query(
    `SELECT repo_id::text AS repo_id, github_login::text AS login, source::text AS source, rank
     FROM repo_maintainers ORDER BY repo_id, source, rank`,
  );
  const snapshots = await handle.pool.query(
    `SELECT repo_id::text AS repo_id, day::text AS day, stars, forks, open_issues FROM repo_snapshots ORDER BY repo_id, day`,
  );
  return JSON.parse(
    JSON.stringify({
      repos: repos.rows,
      issues: issues.rows,
      maintainers: maintainers.rows,
      snapshots: snapshots.rows,
    }),
  ) as unknown;
}

async function jobRunStats(
  handle: DatabaseHandle,
  name: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await handle.pool.query(
    "SELECT status::text AS status, stats FROM job_runs WHERE name = $1 ORDER BY started_at, created_at",
    [name],
  );
  return result.rows as Array<Record<string, unknown>>;
}

describe.skipIf(!hasTestDb)("worker jobs (integration)", () => {
  let handle: DatabaseHandle;
  let fake: FakeGitHub;
  let runner: ReturnType<typeof makeHarness>["runner"];

  beforeAll(() => {
    handle = openTestDatabase();
  });

  afterAll(async () => {
    await handle.close();
  });

  beforeEach(async () => {
    await resetTestData(handle);
    fake = new FakeGitHub();
    runner = makeHarness(handle, fake).runner;
  });

  it("sync-repo twice: identical DB state, maintainers and summary applied", async () => {
    const seeded = await seedRepo(handle, { owner: "octocat", name: "Hello-World", stars: 1 });
    const updated = makeRepoFacts({ stars: 150, openIssuesCount: 7 });
    fake.repos.set("octocat/hello-world", updated);
    fake.contributors.set("octocat/hello-world", [
      makeContributor("alice"),
      makeContributor("bob"),
    ]);
    fake.files.set(
      "octocat/hello-world:CODEOWNERS",
      fileEntry("CODEOWNERS", "* @alice\n*.ts @carol\n"),
    );
    fake.readmes.set(
      "octocat/hello-world",
      "# Hello\n\nThis repository helps beginners contribute to open source with guided first issues and docs.\n",
    );
    fake.issuePages.set("octocat/hello-world", [
      {
        issues: [makeIssueFacts({})],
        hasNextPage: false,
        nextCursor: null,
      },
    ]);

    await runner.run("sync-repo", { repoId: seeded.id });
    const afterFirst = await appState(handle);
    const maintainers = await handle.pool.query(
      "SELECT source::text AS source, github_login::text AS login, rank FROM repo_maintainers WHERE repo_id=$1 ORDER BY source, rank",
      [seeded.id],
    );
    expect(maintainers.rows).toHaveLength(4);

    fake.issuePages.set("octocat/hello-world", [
      { issues: [makeIssueFacts({})], hasNextPage: false, nextCursor: null },
    ]);
    await runner.run("sync-repo", { repoId: seeded.id });
    expect(await appState(handle)).toEqual(afterFirst);
  }, 60_000);

  it("sync-repo 304: notModified counted, facts unchanged", async () => {
    const seeded = await seedRepo(handle, { stars: 42 });
    fake.repos.set("octocat/hello-world", { notModified: true });
    fake.contributors.set("octocat/hello-world", { notModified: true });
    fake.files.set("octocat/hello-world:CODEOWNERS", {
      kind: "file",
      file: {
        path: "CODEOWNERS",
        name: "CODEOWNERS",
        sha: "x",
        size: 0,
        encoding: "utf-8",
        content: "",
        truncated: false,
        htmlUrl: null,
        downloadUrl: null,
      },
    });
    // Replace CODEOWNERS result with a proper 304-shaped entry via contributors: simulate by making CODEOWNERS throw not found and others empty.
    fake.files.delete("octocat/hello-world:CODEOWNERS");
    fake.issuePages.set("octocat/hello-world", [
      { issues: [], hasNextPage: false, nextCursor: null },
    ]);

    const stats = await runner.run("sync-repo", { repoId: seeded.id });
    expect(stats.notModifiedHits).toBeGreaterThanOrEqual(1);
    const row = await getRepoById(handle.pool, seeded.id);
    expect(row?.stars).toBe(42);
  }, 60_000);

  it("sync-repo rename: GitHub ID is identity, full_name updated, status kept", async () => {
    const seeded = await seedRepo(handle, { owner: "oldowner", name: "Old-Name", stars: 5 });
    const renamedFacts = makeRepoFacts({ owner: "newowner", name: "New-Name", stars: 55 });
    fake.repos.set("oldowner/old-name", {
      notModified: false,
      repo: renamedFacts,
      renamedFrom: "oldowner/Old-Name",
    });
    fake.issuePages.set("oldowner/old-name", [
      { issues: [], hasNextPage: false, nextCursor: null },
    ]);
    // sync-issues uses the row owner/name loaded before rename enqueue? It reloads by id.
    fake.issuePages.set("newowner/new-name", [
      { issues: [], hasNextPage: false, nextCursor: null },
    ]);

    await runner.run("sync-repo", { repoId: seeded.id });
    const row = await getRepoById(handle.pool, seeded.id);
    expect(row?.id).toBe(seeded.id);
    expect(row?.fullName.toLowerCase()).toBe("newowner/new-name");
    expect(row?.status).toBe("listed");
    const audits = await handle.pool
      .query(
        "SELECT action FROM audit_log WHERE repo_id IS NULL AND target = $1 AND action = 'repo.renamed'",
        [seeded.id],
      )
      .catch(async () =>
        handle.pool.query(
          "SELECT action FROM audit_log WHERE target = $1 AND action = 'repo.renamed'",
          [seeded.id],
        ),
      );
    expect(audits.rows.length).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it("sync-repo deleted: two consecutive not_found required before removed", async () => {
    const seeded = await seedRepo(handle, {});
    fake.repos.set("octocat/hello-world", notFoundCallError());

    await runner.run("sync-repo", { repoId: seeded.id });
    let row = await getRepoById(handle.pool, seeded.id);
    expect(row?.status).toBe("listed");

    await runner.run("sync-repo", { repoId: seeded.id });
    row = await getRepoById(handle.pool, seeded.id);
    expect(row?.status).toBe("removed");

    const audits = await handle.pool.query(
      "SELECT action FROM audit_log WHERE target = $1 ORDER BY created_at",
      [seeded.id],
    );
    const actions = (audits.rows as Array<{ action: string }>).map((r) => r.action);
    expect(actions.filter((a) => a === "repo.not_found")).toHaveLength(2);
    expect(actions).toContain("repo.removed");
  }, 60_000);

  it("sync-repo archived listed repo becomes hidden with audit", async () => {
    const seeded = await seedRepo(handle, { status: "listed" });
    fake.repos.set("octocat/hello-world", makeRepoFacts({ isArchived: true }));
    fake.issuePages.set("octocat/hello-world", [
      { issues: [], hasNextPage: false, nextCursor: null },
    ]);

    await runner.run("sync-repo", { repoId: seeded.id });
    const row = await getRepoById(handle.pool, seeded.id);
    expect(row?.status).toBe("hidden");
    expect(row?.reviewState).toBe("approved");
    expect(row?.approvedAt).not.toBeNull();
    const audits = await handle.pool.query(
      "SELECT action FROM audit_log WHERE target = $1 AND action = 'repo.archived'",
      [seeded.id],
    );
    expect(audits.rows).toHaveLength(1);

    // Approved+hidden rows are not synced again until re-approved as listed.
    fake.calls.length = 0;
    const skipped = await runner.run("sync-repo", { repoId: seeded.id });
    expect(skipped.skippedNotEligible).toBe(true);
    expect(fake.calls).toEqual([]);
  }, 60_000);

  it("sync-repo and sync-issues skip pending, dismissed, removed and non-listed repos", async () => {
    const pendingHidden = await seedRepo(handle, {
      githubId: 351n,
      nodeId: "R351",
      owner: "gate",
      name: "pending-hidden",
      status: "hidden",
    });
    const approvedHidden = await seedRepo(handle, {
      githubId: 352n,
      nodeId: "R352",
      owner: "gate",
      name: "approved-hidden",
      status: "hidden",
    });
    await handle.pool.query(
      "UPDATE repos SET review_state = 'approved', approved_at = $2 WHERE id = $1",
      [approvedHidden.id, NOW],
    );
    const dismissedHidden = await seedRepo(handle, {
      githubId: 353n,
      nodeId: "R353",
      owner: "gate",
      name: "dismissed-hidden",
      status: "hidden",
    });
    await handle.pool.query(
      `UPDATE repos SET review_state = 'dismissed', review_reason = 'dismissed for test',
         reviewed_at = $2 WHERE id = $1`,
      [dismissedHidden.id, NOW],
    );
    const removed = await seedRepo(handle, {
      githubId: 355n,
      nodeId: "R355",
      owner: "gate",
      name: "removed",
      status: "removed",
    });
    await handle.pool.query(
      "UPDATE repos SET review_state = 'approved', approved_at = $2 WHERE id = $1",
      [removed.id, NOW],
    );

    for (const repo of [pendingHidden, approvedHidden, dismissedHidden, removed]) {
      fake.calls.length = 0;
      const repoStats = await runner.run("sync-repo", { repoId: repo.id });
      if (repo.status === "removed") {
        expect(repoStats.skippedRemoved).toBe(true);
      } else {
        expect(repoStats.skippedNotEligible).toBe(true);
      }
      expect(fake.calls).toEqual([]);

      const issueStats = await runner.run("sync-issues", { repoId: repo.id });
      if (repo.status === "removed") {
        expect(issueStats.skippedRemoved).toBe(true);
      } else {
        expect(issueStats.skippedNotEligible).toBe(true);
      }
      expect(fake.calls).toEqual([]);
    }
    const audits = await handle.pool.query(
      "SELECT COUNT(*)::int AS n FROM audit_log WHERE target = ANY($1::text[])",
      [[pendingHidden.id, approvedHidden.id, dismissedHidden.id, removed.id]],
    );
    expect((audits.rows[0] as { n: number }).n).toBe(0);

    // Control: an approved+listed repo still syncs normally.
    const control = await seedRepo(handle, {});
    fake.repos.set(
      "octocat/hello-world",
      makeRepoFacts({ githubId: 1296269n, owner: "octocat", name: "Hello-World", stars: 777 }),
    );
    fake.issuePages.set("octocat/hello-world", [
      {
        issues: [makeIssueFacts({ githubId: 9301n, nodeId: "I_gate_control", number: 1 })],
        hasNextPage: false,
        nextCursor: null,
      },
    ]);
    const controlStats = await runner.run("sync-repo", { repoId: control.id });
    expect(controlStats.skippedNotEligible).toBeUndefined();
    expect(fake.calls).toContain("getRepo:octocat/Hello-World");
    expect(fake.calls).toContain("issuesPage:octocat/Hello-World");
    expect((await getRepoById(handle.pool, control.id))?.stars).toBe(777);
    const controlIssues = await handle.pool.query(
      "SELECT rating_state::text AS rating_state FROM issues WHERE github_id = 9301",
    );
    expect(controlIssues.rows).toEqual([{ rating_state: "rated" }]);
  }, 60_000);

  it("sync-issues: complete fetch closes absent, preserves manual/ai/calibrated ratings; truncated fetch does not", async () => {
    const seeded = await seedRepo(handle, {});
    // Existing manual, stale heuristic, manual-rating, AI and calibrated issues.
    await handle.pool.query(
      `INSERT INTO issues (github_id, node_id, repo_id, number, title, state, labels, comments_count,
         github_created_at, github_updated_at, rating, rating_source, rating_reasons, points)
       VALUES
         (9001,'I_manual',$1,101,'Manual issue','open',ARRAY['good first issue'],0,now(),now(),2000,'manual','["Manual rating."]'::jsonb,200),
         (9002,'I_stale',$1,102,'Stale issue','open',ARRAY[]::text[],0,now(),now(),600,'heuristic','["Heuristic rating."]'::jsonb,60),
         (9006,'I_rating_manual',$1,106,'Rating manual issue','open',ARRAY[]::text[],0,now(),now(),900,'manual','["Manual rating source."]'::jsonb,90),
         (9007,'I_ai',$1,107,'AI issue','open',ARRAY[]::text[],0,now(),now(),1300,'ai','["AI rating."]'::jsonb,130),
         (9008,'I_calibrated',$1,108,'Calibrated issue','open',ARRAY[]::text[],0,now(),now(),1100,'calibrated','["Calibrated rating."]'::jsonb,110)`,
      [seeded.id],
    );

    // Truncated: page cap hit, always hasNextPage.
    fake.issuePages.set("octocat/hello-world", [
      {
        issues: [makeIssueFacts({ githubId: 9003n, number: 103 })],
        hasNextPage: true,
        nextCursor: "c2",
      },
      {
        issues: [makeIssueFacts({ githubId: 9004n, number: 104 })],
        hasNextPage: true,
        nextCursor: "c3",
      },
    ]);
    const truncatedStats = await runner.run("sync-issues", {
      repoId: seeded.id,
      maxPages: 2,
      pageSize: 1,
    });
    expect(truncatedStats.truncated).toBe(true);
    let stale = await handle.pool.query(
      "SELECT state::text AS state FROM issues WHERE github_id = 9002",
    );
    expect((stale.rows[0] as { state: string }).state).toBe("open");
    let inserted = await handle.pool.query(
      "SELECT COUNT(*)::int AS n FROM issues WHERE github_id = 9003",
    );
    expect((inserted.rows[0] as { n: number }).n).toBe(0);

    // Complete fetch: 9001, 9006, 9007 and 9008 returned with conflicting labels,
    // but manual/AI/calibrated ratings are preserved; 9002 absent -> closed.
    fake.issuePages.set("octocat/hello-world", [
      {
        issues: [
          makeIssueFacts({
            githubId: 9001n,
            nodeId: "I_manual",
            number: 101,
            labels: ["good first issue"],
          }),
          makeIssueFacts({
            githubId: 9006n,
            nodeId: "I_rating_manual",
            number: 106,
            labels: ["performance"],
          }),
          makeIssueFacts({
            githubId: 9007n,
            nodeId: "I_ai",
            number: 107,
            labels: ["hard"],
          }),
          makeIssueFacts({
            githubId: 9008n,
            nodeId: "I_calibrated",
            number: 108,
            labels: ["good first issue"],
          }),
        ],
        hasNextPage: false,
        nextCursor: null,
      },
    ]);
    await runner.run("sync-issues", { repoId: seeded.id });
    const preservedRows = await handle.pool.query(
      `SELECT github_id::text AS gid, rating, rating_source::text AS rs, rating_reasons, points
       FROM issues WHERE github_id IN (9001, 9006, 9007, 9008) ORDER BY github_id`,
    );
    expect(preservedRows.rows).toEqual([
      {
        gid: "9001",
        rating: 2000,
        rs: "manual",
        rating_reasons: ["Manual rating."],
        points: 200,
      },
      {
        gid: "9006",
        rating: 900,
        rs: "manual",
        rating_reasons: ["Manual rating source."],
        points: 90,
      },
      {
        gid: "9007",
        rating: 1300,
        rs: "ai",
        rating_reasons: ["AI rating."],
        points: 130,
      },
      {
        gid: "9008",
        rating: 1100,
        rs: "calibrated",
        rating_reasons: ["Calibrated rating."],
        points: 110,
      },
    ]);
    stale = await handle.pool.query(
      "SELECT state::text AS state FROM issues WHERE github_id = 9002",
    );
    expect((stale.rows[0] as { state: string }).state).toBe("closed");
    expect((await jobRunStats(handle, "rate-ai")).length).toBeGreaterThanOrEqual(1);

    // Page failure: nothing written, job_runs stats record truncated.
    fake.issuePages.set("octocat/hello-world", [
      {
        issues: [makeIssueFacts({ githubId: 9005n, number: 105 })],
        hasNextPage: true,
        nextCursor: "c2",
      },
      new Error("transient page failure"),
    ]);
    await expect(
      runner.run("sync-issues", { repoId: seeded.id, maxPages: 5, pageSize: 1 }),
    ).rejects.toThrow();
    inserted = await handle.pool.query(
      "SELECT COUNT(*)::int AS n FROM issues WHERE github_id = 9005",
    );
    expect((inserted.rows[0] as { n: number }).n).toBe(0);
    const runs = await jobRunStats(handle, "sync-issues");
    const failedTruncated = runs.some((r) => {
      const stats = r.stats as Record<string, unknown>;
      return r.status === "failed" && stats.truncated === true;
    });
    expect(failedTruncated).toBe(true);
  }, 60_000);

  it("discover-repos records every candidate pending with evidence/gates and reruns identically", async () => {
    const good = makeRepoFacts({
      githubId: 201n,
      owner: "good",
      name: "repo",
      fullName: "good/repo",
      nodeId: "R_good",
      openIssuesCount: 5,
      licenseSpdx: "MIT",
      pushedAt: new Date("2026-12-01T00:00:00Z"),
    });
    const archived = makeRepoFacts({
      githubId: 202n,
      owner: "bad",
      name: "arch",
      nodeId: "R_arch",
      isArchived: true,
    });
    const noLicense = makeRepoFacts({
      githubId: 203n,
      owner: "bad",
      name: "nolic",
      nodeId: "R_nolic",
      licenseSpdx: null,
    });
    const stalePush = makeRepoFacts({
      githubId: 204n,
      owner: "bad",
      name: "old",
      nodeId: "R_old",
      pushedAt: new Date("2024-01-01T00:00:00Z"),
    });
    const fork = makeRepoFacts({
      githubId: 205n,
      owner: "bad",
      name: "fork",
      nodeId: "R_fork",
      isFork: true,
    });
    const fewIssues = makeRepoFacts({
      githubId: 206n,
      owner: "bad",
      name: "few",
      nodeId: "R_few",
      openIssuesCount: 1,
    });
    fake.searchItems = [good, archived, noLicense, stalePush, fork, fewIssues];

    const stats = await runner.run("discover-repos", {
      queries: ["topic:good-first-issue"],
      maxPagesPerQuery: 1,
      perPage: 100,
    });
    expect(stats.candidatesFound).toBe(6);
    expect(stats.itemsProcessed).toBe(6);
    expect(stats.rejected).toBe(5);
    expect(stats.inserted).toBe(6);
    const stateAfterFirst = await appState(handle);
    const rows = await handle.pool.query(
      `SELECT github_id::text AS gid, status::text AS status, review_state::text AS review_state,
              quality_gate_status::text AS gate, discovery_evidence
       FROM repos ORDER BY github_id`,
    );
    expect(rows.rows).toHaveLength(6);
    for (const row of rows.rows as Array<Record<string, unknown>>) {
      expect(row).toMatchObject({ status: "hidden", review_state: "pending" });
      const evidence = row.discovery_evidence as Record<string, unknown>;
      expect(evidence).toMatchObject({
        source: "search",
        query: "topic:good-first-issue",
        foundAt: NOW.toISOString(),
      });
    }
    const gates = new Map(
      (rows.rows as Array<{ gid: string; gate: string }>).map((row) => [row.gid, row.gate]),
    );
    expect(gates.get("201")).toBe("pass");
    expect(gates.get("202")).toBe("fail");
    expect(gates.get("203")).toBe("fail");
    expect(gates.get("204")).toBe("fail");
    expect(gates.get("205")).toBe("fail");
    expect(gates.get("206")).toBe("fail");
    const row = await getRepoByFullName(handle.pool, "good/repo");
    expect(row?.status).toBe("hidden");
    expect(row?.reviewState).toBe("pending");

    await runner.run("discover-repos", {
      queries: ["topic:good-first-issue"],
      maxPagesPerQuery: 1,
      perPage: 100,
    });
    expect(await appState(handle)).toEqual(stateAfterFirst);
  }, 60_000);

  it("discover-repos never resurrects dismissed or removed rows", async () => {
    const dismissedFacts = makeRepoFacts({
      githubId: 211n,
      owner: "bad",
      name: "dismissed",
      nodeId: "R_dismissed",
    });
    fake.searchItems = [dismissedFacts];
    await runner.run("discover-repos", {
      queries: ["topic:good-first-issue"],
      maxPagesPerQuery: 1,
      perPage: 100,
    });
    const dismissAction = await handle.pool.query(
      `UPDATE repos
       SET review_state = 'dismissed', approved_at = NULL, approved_by = NULL,
           review_reason = 'not a fit', reviewed_at = now(),
           discovery_evidence = '{"source":"manual"}'::jsonb
       WHERE github_id = 211`,
    );
    expect(dismissAction.rowCount).toBe(1);

    const stats = await runner.run("discover-repos", {
      queries: ["topic:good-first-issue"],
      maxPagesPerQuery: 1,
      perPage: 100,
    });
    expect(stats).toMatchObject({ candidatesFound: 1, itemsProcessed: 1, rejected: 0 });
    const row = await getRepoByFullName(handle.pool, "bad/dismissed");
    expect(row?.status).toBe("hidden");
    expect(row?.reviewState).toBe("dismissed");
    expect(row?.reviewReason).toBe("not a fit");
    expect(row?.discoveryEvidence).toEqual({ source: "manual" });

    // Removed rows also stay removed on rediscovery.
    await handle.pool.query("UPDATE repos SET status = 'removed' WHERE github_id = 211");
    await runner.run("discover-repos", {
      queries: ["topic:good-first-issue"],
      maxPagesPerQuery: 1,
      perPage: 100,
    });
    const removed = await getRepoByFullName(handle.pool, "bad/dismissed");
    expect(removed?.status).toBe("removed");
    expect(removed?.reviewState).toBe("dismissed");
  }, 60_000);

  it("schedule-sync due selection + quota guard", async () => {
    const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000);
    await seedRepo(handle, {
      githubId: 301n,
      nodeId: "R301",
      owner: "a",
      name: "hot",
      lastSyncedAt: null,
      pushedAt: new Date("2026-12-16T00:00:00Z"),
      trendingScore: undefined,
    } as never);
    // set trending for hot
    await handle.pool.query("UPDATE repos SET trending_score = 5 WHERE github_id = 301");
    await seedRepo(handle, {
      githubId: 302n,
      nodeId: "R302",
      owner: "a",
      name: "quiet-notdue",
      lastSyncedAt: hoursAgo(23),
      pushedAt: new Date("2020-01-01T00:00:00Z"),
    });
    await seedRepo(handle, {
      githubId: 303n,
      nodeId: "R303",
      owner: "a",
      name: "quiet-due",
      lastSyncedAt: hoursAgo(25),
      pushedAt: new Date("2020-01-01T00:00:00Z"),
    });
    await seedRepo(handle, {
      githubId: 304n,
      nodeId: "R304",
      owner: "a",
      name: "hidden-new",
      status: "hidden",
      lastSyncedAt: null,
    });
    await seedRepo(handle, {
      githubId: 305n,
      nodeId: "R305",
      owner: "a",
      name: "hidden-2d",
      status: "hidden",
      lastSyncedAt: hoursAgo(48),
    });
    await seedRepo(handle, {
      githubId: 306n,
      nodeId: "R306",
      owner: "a",
      name: "hidden-8d",
      status: "hidden",
      lastSyncedAt: hoursAgo(24 * 8),
    });
    await seedRepo(handle, {
      githubId: 307n,
      nodeId: "R307",
      owner: "a",
      name: "removed",
      status: "removed",
      lastSyncedAt: null,
    });
    // Approved but hidden (for example archived) is still not scheduled.
    await seedRepo(handle, {
      githubId: 308n,
      nodeId: "R308",
      owner: "a",
      name: "approved-hidden",
      status: "hidden",
      lastSyncedAt: hoursAgo(48),
    });
    await handle.pool.query(
      "UPDATE repos SET review_state = 'approved', approved_at = $1 WHERE github_id = 308",
      [NOW],
    );

    const due = await listDueRepos(handle.pool, NOW, 100);
    const dueIds = due.map((r) => r.githubId.toString()).sort();
    expect(dueIds).toEqual(["301", "303"]);

    // Fake sync targets for due repos so direct child runs succeed quietly.
    for (const repo of due) {
      fake.repos.set(
        repo.fullName.toLowerCase(),
        makeRepoFacts({
          githubId: repo.githubId,
          nodeId: repo.nodeId,
          owner: repo.owner,
          name: repo.name,
          fullName: repo.fullName,
        }),
      );
      fake.issuePages.set(repo.fullName.toLowerCase(), [
        { issues: [], hasNextPage: false, nextCursor: null },
      ]);
    }

    const stats = await runner.run("schedule-sync", { batchLimit: 100 });
    expect(stats.due).toBe(2);
    expect(stats.outboxProcessed).toBe(0);

    // Quota guard: below 20% remaining enqueues nothing.
    const before = (await jobRunStats(handle, "sync-repo")).length;
    fake.quota = { limit: 5000, remaining: 100 };
    const guarded = await runner.run("schedule-sync", { batchLimit: 100 });
    expect(guarded.quotaGuard).toBe(true);
    expect((await jobRunStats(handle, "sync-repo")).length).toBe(before);
  }, 60_000);

  it("schedule-sync drains approved outbox rows in request order and marks ineligible rows processed", async () => {
    const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000);
    const eligibleA = await seedRepo(handle, {
      githubId: 311n,
      nodeId: "R311",
      owner: "outbox",
      name: "eligible-a",
      lastSyncedAt: hoursAgo(25),
    });
    const eligibleB = await seedRepo(handle, {
      githubId: 312n,
      nodeId: "R312",
      owner: "outbox",
      name: "eligible-b",
      lastSyncedAt: hoursAgo(25),
    });
    const pendingHidden = await seedRepo(handle, {
      githubId: 313n,
      nodeId: "R313",
      owner: "outbox",
      name: "pending-hidden",
      status: "hidden",
      lastSyncedAt: null,
    });
    const approvedHidden = await seedRepo(handle, {
      githubId: 314n,
      nodeId: "R314",
      owner: "outbox",
      name: "approved-hidden",
      status: "hidden",
      lastSyncedAt: null,
    });
    await handle.pool.query(
      "UPDATE repos SET review_state = 'approved', approved_at = $2 WHERE id = $1",
      [approvedHidden.id, NOW],
    );
    const dismissedHidden = await seedRepo(handle, {
      githubId: 315n,
      nodeId: "R315",
      owner: "outbox",
      name: "dismissed-hidden",
      status: "hidden",
      lastSyncedAt: null,
    });
    await handle.pool.query(
      `UPDATE repos SET review_state = 'dismissed', review_reason = 'no',
         reviewed_at = $2 WHERE id = $1`,
      [dismissedHidden.id, NOW],
    );
    const removed = await seedRepo(handle, {
      githubId: 316n,
      nodeId: "R316",
      owner: "outbox",
      name: "removed",
      status: "removed",
      lastSyncedAt: null,
    });

    const t0 = new Date(NOW.getTime() - 60_000);
    const t1 = new Date(NOW.getTime() - 50_000);
    const t2 = new Date(NOW.getTime() - 40_000);
    const t3 = new Date(NOW.getTime() - 30_000);
    const t4 = new Date(NOW.getTime() - 20_000);
    const t5 = new Date(NOW.getTime() - 10_000);
    await handle.pool.query(
      `INSERT INTO repo_ingestion_queue (repo_id, reason, requested_at) VALUES
         ($1,'admin_approved',$7),($2,'admin_approved',$8),($3,'admin_approved',$9),
         ($4,'admin_override',$10),($5,'admin_approved',$11),($6,'admin_approved',$12)`,
      [
        eligibleB.id,
        eligibleA.id,
        pendingHidden.id,
        approvedHidden.id,
        dismissedHidden.id,
        removed.id,
        t0,
        t1,
        t2,
        t3,
        t4,
        t5,
      ],
    );

    const sent: Array<{ name: string; data: unknown; options: unknown }> = [];
    const fakeBoss = {
      async send(name: string, data: unknown, options?: unknown) {
        sent.push({ name, data, options });
        return "job-id";
      },
    } as unknown as PgBoss;
    const { runner: outboxRunner } = makeHarness(handle, fake, fakeBoss);

    // Quota guard leaves every outbox row pending.
    fake.quota = { limit: 5000, remaining: 100 };
    const guarded = await outboxRunner.run("schedule-sync", { batchLimit: 100 });
    expect(guarded.quotaGuard).toBe(true);
    expect(sent).toHaveLength(0);
    const pendingAfterGuard = await handle.pool.query(
      "SELECT COUNT(*)::int AS n FROM repo_ingestion_queue WHERE processed_at IS NULL",
    );
    expect((pendingAfterGuard.rows[0] as { n: number }).n).toBe(6);

    fake.quota = { limit: 5000, remaining: 4999 };
    const stats = await outboxRunner.run("schedule-sync", { batchLimit: 100 });
    expect(stats).toMatchObject({
      outboxProcessed: 6,
      outboxEnqueued: 2,
      due: 0,
      enqueued: 0,
    });
    expect(sent.map((job) => ({ name: job.name, data: job.data }))).toEqual([
      { name: "sync-repo", data: { repoId: eligibleB.id } },
      { name: "sync-repo", data: { repoId: eligibleA.id } },
    ]);
    for (const job of sent) {
      expect(job.options).toMatchObject({
        singletonKey: `sync-repo:${(job.data as { repoId: string }).repoId}`,
        priority: 1,
      });
    }
    const outbox = await handle.pool.query(
      `SELECT repo_id::text AS repo_id, processed_at,
              extract(epoch from processed_at)::bigint AS processed_epoch
       FROM repo_ingestion_queue ORDER BY requested_at`,
    );
    expect(outbox.rows).toHaveLength(6);
    expect(
      (outbox.rows as Array<{ processed_at: Date | null }>).every(
        (row) => row.processed_at !== null,
      ),
    ).toBe(true);

    // Simulate the enqueued sync jobs completing, then rerun: processed outbox
    // rows are not re-enqueued and nothing else is due.
    await handle.pool.query("UPDATE repos SET last_synced_at = $2 WHERE id = ANY($1::uuid[])", [
      [eligibleA.id, eligibleB.id],
      NOW,
    ]);
    const again = await outboxRunner.run("schedule-sync", { batchLimit: 100 });
    expect(again).toMatchObject({ outboxProcessed: 0, outboxEnqueued: 0, due: 0 });
    expect(sent).toHaveLength(2);
  }, 60_000);

  it("snapshot-stars idempotent per day; recompute-trending uses core score", async () => {
    const seeded = await seedRepo(handle, { stars: 120, forks: 10, openIssuesCount: 3 });
    const first = await runner.run("snapshot-stars", {});
    expect(first.itemsProcessed).toBe(1);
    const second = await runner.run("snapshot-stars", {});
    expect(second.itemsProcessed).toBe(0);
    const snaps = await handle.pool.query(
      "SELECT COUNT(*)::int AS n FROM repo_snapshots WHERE repo_id = $1",
      [seeded.id],
    );
    expect((snaps.rows[0] as { n: number }).n).toBe(1);

    // Baseline 8 days before NOW-day.
    await handle.pool.query(
      "INSERT INTO repo_snapshots (repo_id, day, stars, forks, open_issues) VALUES ($1, ($2::date - 8), 100, 8, 2)",
      [seeded.id, utcDay(NOW)],
    );
    await handle.pool.query(
      "INSERT INTO issues (github_id, node_id, repo_id, number, title, state, labels, comments_count, github_created_at, github_updated_at, rating, rating_source, rating_reasons, points) VALUES (9101,'I_gf',$1,1,'gf','open',ARRAY['good first issue'],0,now(),now(),600,'heuristic','[]'::jsonb,60)",
      [seeded.id],
    );
    const expected = trendingScore({
      starsGained7d: 20,
      forksGained7d: 2,
      goodFirstIssueCount: 1,
      ageDays: Math.max(0, (NOW.getTime() - (seeded.githubCreatedAt ?? NOW).getTime()) / 86400000),
    }).score;
    await runner.run("recompute-trending", {});
    const row = await getRepoById(handle.pool, seeded.id);
    expect(Number(row?.trendingScore)).toBeCloseTo(expected, 4);
  }, 60_000);

  it("refresh-leaderboards runs concurrently refresh twice", async () => {
    const stats = await runner.run("refresh-leaderboards", {});
    expect(stats.itemsProcessed).toBe(2);
    await runner.run("refresh-leaderboards", {});
  }, 60_000);

  it("sync-issues persists mentioned_files_count and feeds title, body and mention signals into rating", async () => {
    const seeded = await seedRepo(handle, {});
    fake.issuePages.set("octocat/hello-world", [
      {
        issues: [
          makeIssueFacts({
            githubId: 9101n,
            nodeId: "I_mentions",
            number: 201,
            title: "Generic issue",
            bodyExcerpt: "x".repeat(120),
            mentionedFilesCount: 3,
            labels: [],
          }),
          makeIssueFacts({
            githubId: 9102n,
            nodeId: "I_typo",
            number: 202,
            title: "Typo in X",
            bodyExcerpt: "x".repeat(40),
            mentionedFilesCount: 0,
            labels: [],
          }),
          makeIssueFacts({
            githubId: 9103n,
            nodeId: "I_additive",
            number: 203,
            title: "Fix docs",
            bodyExcerpt: "x".repeat(120),
            mentionedFilesCount: 2,
            labels: ["enhancement"],
          }),
        ],
        hasNextPage: false,
        nextCursor: null,
      },
    ]);

    await runner.run("sync-issues", { repoId: seeded.id });
    const rows = await handle.pool.query(
      `SELECT github_id::text AS gid, mentioned_files_count AS files,
              rating, rating_source::text AS rating_source,
              rating_state::text AS rating_state, points
       FROM issues WHERE repo_id = $1 ORDER BY github_id`,
      [seeded.id],
    );
    expect(rows.rows).toEqual([
      {
        gid: "9101",
        files: 3,
        rating: 1000,
        rating_source: "heuristic",
        rating_state: "rated",
        points: 100,
      },
      {
        gid: "9102",
        files: 0,
        rating: 500,
        rating_source: "heuristic",
        rating_state: "rated",
        points: 50,
      },
      {
        gid: "9103",
        files: 2,
        rating: 700,
        rating_source: "heuristic",
        rating_state: "rated",
        points: 70,
      },
    ]);
    const reasons = await handle.pool.query(
      `SELECT github_id::text AS gid, rating_reasons FROM issues
       WHERE github_id IN (9101, 9103) ORDER BY github_id`,
    );
    const reasonText = (reasons.rows as Array<{ rating_reasons: string[] }>)
      .map((row) => row.rating_reasons.join(" "))
      .join(" ");
    expect(reasonText).toContain("Mentioned files 3");
    expect(reasonText).toContain("Trivial signal");
    expect(reasonText).toContain("Feature label signal(s) matched");
  }, 60_000);

  it("rerate-issues updates only heuristic/label future ratings, keeps manual/ai/calibrated and frozen claims, reruns idempotently", async () => {
    const seeded = await seedRepo(handle, {});
    await handle.pool.query(
      `INSERT INTO issues (
         github_id, node_id, repo_id, number, title, body_excerpt, mentioned_files_count,
         state, labels, comments_count, github_created_at, github_updated_at,
         rating, rating_source, rating_reasons, points
       ) VALUES
         (9501,'I_rerate_h',$1,301,'Generic issue',$2,3,'open',ARRAY[]::text[],0,
          '2026-12-01T00:00:00Z','2026-12-10T00:00:00Z',500,'heuristic','["stale"]'::jsonb,50),
         (9502,'I_rerate_l',$1,302,'Generic issue',$2,0,'open',ARRAY['good first issue'],0,
          '2026-12-01T00:00:00Z','2026-12-10T00:00:00Z',500,'label','["stale"]'::jsonb,50),
         (9503,'I_rerate_manual',$1,303,'Generic issue',$2,3,'open',ARRAY['good first issue'],0,
          '2026-12-01T00:00:00Z','2026-12-10T00:00:00Z',500,'manual','["manual pinned"]'::jsonb,50),
         (9504,'I_rerate_ai',$1,304,'Generic issue',$2,0,'open',ARRAY[]::text[],0,
          '2026-12-01T00:00:00Z','2026-12-10T00:00:00Z',700,'ai','["ai rating"]'::jsonb,70),
         (9505,'I_rerate_calibrated',$1,305,'Generic issue',$2,0,'open',ARRAY[]::text[],0,
          '2026-12-01T00:00:00Z','2026-12-10T00:00:00Z',1100,'calibrated','["calibrated"]'::jsonb,110),
         (9506,'I_rerate_manual_rating',$1,306,'Generic issue',$2,0,'open',ARRAY[]::text[],0,
          '2026-12-01T00:00:00Z','2026-12-10T00:00:00Z',900,'manual','["manual rating"]'::jsonb,90)`,
      [seeded.id, "x".repeat(120)],
    );
    const user = await handle.pool.query(
      "INSERT INTO users (github_id, login) VALUES (99501, 'rerate-user') RETURNING id",
    );
    const userId = (user.rows[0] as { id: string }).id;
    await handle.pool.query(
      `INSERT INTO claims (user_id, issue_id, difficulty_at_claim, rating_at_claim, points_at_claim)
       SELECT $1, id, 'easy', 500, 50 FROM issues WHERE github_id IN (9501, 9502)`,
      [userId],
    );

    const snapshotIssues = async () =>
      (
        await handle.pool.query(
          `SELECT github_id::text AS gid, rating, rating_source::text AS rating_source,
                  rating_reasons, points
           FROM issues ORDER BY github_id`,
        )
      ).rows;
    const snapshotClaims = async () =>
      (
        await handle.pool.query(
          `SELECT c.id::text AS id, u.login, c.difficulty_at_claim::text AS difficulty_at_claim,
                  c.rating_at_claim, c.points_at_claim, c.status::text AS status
           FROM claims c JOIN users u ON u.id = c.user_id ORDER BY c.id`,
        )
      ).rows;

    const claimsBefore = await snapshotClaims();
    const stats = await runner.run("rerate-issues", { batchSize: 1 });
    expect(stats).toMatchObject({
      itemsProcessed: 2,
      updated: 2,
      affectedRepos: 1,
      batches: 2,
      revalidateBatches: 1,
    });

    const after = await snapshotIssues();
    const byId = new Map(
      (after as Array<Record<string, unknown>>).map((row) => [String(row.gid), row]),
    );
    expect(byId.get("9501")).toMatchObject({
      rating: 1000,
      rating_source: "heuristic",
      points: 100,
    });
    expect(((byId.get("9501")?.rating_reasons as string[] | undefined) ?? []).join(" ")).toContain(
      "Mentioned files 3",
    );
    expect(byId.get("9502")).toMatchObject({
      rating: 600,
      rating_source: "label",
      points: 60,
    });
    expect(byId.get("9503")).toMatchObject({
      rating: 500,
      rating_source: "manual",
      points: 50,
      rating_reasons: ["manual pinned"],
    });
    expect(byId.get("9504")).toMatchObject({
      rating: 700,
      rating_source: "ai",
      rating_reasons: ["ai rating"],
      points: 70,
    });
    expect(byId.get("9505")).toMatchObject({
      rating: 1100,
      rating_source: "calibrated",
      rating_reasons: ["calibrated"],
      points: 110,
    });
    expect(byId.get("9506")).toMatchObject({
      rating: 900,
      rating_source: "manual",
      rating_reasons: ["manual rating"],
      points: 90,
    });
    expect(await snapshotClaims()).toEqual(claimsBefore);

    const revalidateRuns = await handle.pool.query(
      "SELECT stats FROM job_runs WHERE name = 'revalidate-web' ORDER BY created_at",
    );
    const tagCalls = (revalidateRuns.rows as Array<{ stats: { tags?: string[] } }>).map(
      (row) => row.stats.tags,
    );
    expect(tagCalls.flat()).toEqual(["home", "issues", "repo-page", `repo:${seeded.id}`]);

    const issuesAfterFirst = await snapshotIssues();
    const second = await runner.run("rerate-issues", { batchSize: 1 });
    expect(second).toMatchObject({ itemsProcessed: 2, updated: 0, affectedRepos: 0 });
    expect(await snapshotIssues()).toEqual(issuesAfterFirst);
    expect(await snapshotClaims()).toEqual(claimsBefore);
  }, 60_000);

  it("rerate-issues chunks affected repo revalidation tags to the payload maximum of 20", async () => {
    const repos: RepoRow[] = [];
    for (let index = 0; index < 18; index += 1) {
      repos.push(
        await seedRepo(handle, {
          githubId: BigInt(500 + index),
          nodeId: `R_chunk_${index}`,
          owner: "chunk",
          name: `repo-${index}`,
        }),
      );
    }
    for (const [index, repo] of repos.entries()) {
      await handle.pool.query(
        `INSERT INTO issues (
           github_id, node_id, repo_id, number, title, body_excerpt, mentioned_files_count,
           state, labels, comments_count, github_created_at, github_updated_at,
           rating, rating_source, rating_reasons, points
         ) VALUES ($1,$2,$3,$4,'Generic issue',$5,3,'open',ARRAY[]::text[],0,
           '2026-12-01T00:00:00Z','2026-12-10T00:00:00Z',500,'heuristic','[]'::jsonb,50)`,
        [9600 + index, `I_chunk_${index}`, repo.id, index + 1, "x".repeat(120)],
      );
    }

    const stats = await runner.run("rerate-issues", { batchSize: 100 });
    expect(stats).toMatchObject({
      itemsProcessed: 18,
      updated: 18,
      affectedRepos: 18,
      revalidateBatches: 2,
    });
    const runs = await handle.pool.query(
      "SELECT stats FROM job_runs WHERE name = 'revalidate-web' ORDER BY created_at",
    );
    const tagCalls = (runs.rows as Array<{ stats: { tags?: string[] } }>).map(
      (row) => row.stats.tags ?? [],
    );
    expect(tagCalls.map((tags) => tags.length)).toEqual([20, 1]);
    const allTags = tagCalls.flat();
    expect(new Set(allTags).size).toBe(21);
    expect(allTags).toEqual(
      expect.arrayContaining([
        "home",
        "issues",
        "repo-page",
        ...repos.map((repo) => `repo:${repo.id}`),
      ]),
    );
  }, 60_000);

  it("poison repo fails alone; rate-limited repo in a batch does not block others", async () => {
    const good = await seedRepo(handle, {
      githubId: 401n,
      nodeId: "R401",
      owner: "x",
      name: "good",
    });
    const poison = await seedRepo(handle, {
      githubId: 402n,
      nodeId: "R402",
      owner: "x",
      name: "poison",
    });
    const limited = await seedRepo(handle, {
      githubId: 403n,
      nodeId: "R403",
      owner: "x",
      name: "limited",
    });
    fake.repos.set(
      "x/good",
      makeRepoFacts({
        githubId: 401n,
        nodeId: "R401",
        owner: "x",
        name: "good",
        fullName: "x/good",
        stars: 999,
      }),
    );
    fake.repos.set("x/poison", new Error("boom"));
    fake.repos.set("x/limited", rateLimitedSignal(new Date(NOW.getTime() + 3600_000)));
    fake.issuePages.set("x/good", [{ issues: [], hasNextPage: false, nextCursor: null }]);

    await runner.run("sync-repo", { repoId: good.id });
    await expect(runner.run("sync-repo", { repoId: poison.id })).rejects.toThrow("boom");
    await expect(runner.run("sync-repo", { repoId: limited.id })).rejects.toBeInstanceOf(
      RateLimitedSignal,
    );

    expect((await getRepoById(handle.pool, good.id))?.stars).toBe(999);
    expect((await getRepoById(handle.pool, poison.id))?.stars).toBe(100);
    const runs = await jobRunStats(handle, "sync-repo");
    expect(runs.some((r) => r.status === "failed")).toBe(true);
  }, 60_000);
});

describe.skipIf(!hasTestDb)("pg-boss recovery (integration)", () => {
  it("retries a transiently failing job and applies state once", async () => {
    const handle = openTestDatabase();
    let boss: ReturnType<typeof createPgBoss> | null = null;
    try {
      await resetTestData(handle);
      const testUrl = resolveSafeTestDatabaseUrl();
      // Production startup enforces the direct endpoint; the hosted test
      // branch is reached through its pooler endpoint in this environment.
      const seeded = await seedRepo(handle, { stars: 1 });

      const fake = new FakeGitHub();
      let attempts = 0;
      const updated = makeRepoFacts({ stars: 321 });
      fake.repos.set("octocat/hello-world", updated);
      const originalGetRepo = fake.getRepo.bind(fake);
      fake.getRepo = async (owner: string, repo: string) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("transient boom");
        }
        return originalGetRepo(owner, repo);
      };
      fake.issuePages.set("octocat/hello-world", [
        { issues: [], hasNextPage: false, nextCursor: null },
      ]);

      boss = createPgBoss(
        testUrl,
        { pollIntervalSeconds: 1, maintenanceIntervalSeconds: 5 },
        { skipDirectCheck: true },
      );
      const { runner } = createRuntime({
        pool: handle.pool,
        db: handle.db,
        github: fake,
        logger: pino({ level: "silent" }),
        boss,
        now: () => new Date(NOW),
        fetchFn: okFetch(),
        siteUrl: "http://localhost:3000",
        revalidateSecret: "test-revalidate-secret-0123456789",
        isDev: true,
      });
      await boss.start();
      await registerBoss(
        boss,
        runner,
        ["sync-repo"],
        { pollIntervalSeconds: 1, maintenanceIntervalSeconds: 5 },
        pino({ level: "silent" }),
      );
      const jobId = await boss.send(
        "sync-repo",
        { repoId: seeded.id },
        {
          retryLimit: 3,
          retryDelay: 1,
          retryBackoff: false,
          expireInSeconds: 60,
        },
      );
      expect(jobId).not.toBeNull();

      const deadline = Date.now() + 30_000;
      let stars = 1;
      while (Date.now() < deadline) {
        const row = await getRepoById(handle.pool, seeded.id);
        stars = row?.stars ?? 1;
        if (stars === 321) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(stars).toBe(321);
      // Exactly one repo row (no duplicates after retry).
      const count = await handle.pool.query(
        "SELECT COUNT(*)::int AS n FROM repos WHERE github_id = 1296269",
      );
      expect((count.rows[0] as { n: number }).n).toBe(1);
    } finally {
      await boss?.stop({ graceful: true, timeout: 5000 }).catch(() => undefined);
      await handle.close();
    }
  }, 90_000);
});
