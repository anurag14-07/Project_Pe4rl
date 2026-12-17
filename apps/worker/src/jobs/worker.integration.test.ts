import { trendingScore } from "@osquest/core";
import type { DatabaseHandle } from "@osquest/db";
import {
  openTestDatabase,
  resetTestData,
  resolveSafeTestDatabaseUrl,
} from "@osquest/db/test-support";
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

export function makeHarness(handle: DatabaseHandle, fake: FakeGitHub) {
  const logger = pino({ level: "silent" });
  return createRuntime({
    pool: handle.pool,
    db: handle.db,
    github: fake,
    logger,
    boss: null,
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
       default_branch, is_archived, is_fork, status::text AS status, listed_at, last_synced_at, trending_score::text AS trending
     FROM repos ORDER BY github_id`,
  );
  const issues = await handle.pool.query(
    `SELECT github_id::text AS gid, number, title, state::text AS state, labels, comments_count,
       difficulty::text AS difficulty, difficulty_source::text AS source, rating,
       rating_source::text AS rating_source, rating_reasons, points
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
    const audits = await handle.pool.query(
      "SELECT action FROM audit_log WHERE target = $1 AND action = 'repo.archived'",
      [seeded.id],
    );
    expect(audits.rows).toHaveLength(1);
  }, 60_000);

  it("sync-issues: complete fetch closes absent, preserves manual difficulty or rating; truncated fetch does not", async () => {
    const seeded = await seedRepo(handle, {});
    // Existing manual-difficulty issue 9001, legacy stale issue 9002, and manual-rating issue 9006.
    await handle.pool.query(
      `INSERT INTO issues (github_id, node_id, repo_id, number, title, state, labels, comments_count,
         github_created_at, github_updated_at, difficulty, difficulty_source, rating, rating_source,
         rating_reasons, points)
       VALUES
         (9001,'I_manual',$1,101,'Manual issue','open',ARRAY['good first issue'],0,now(),now(),'hard','manual',2000,'manual','["Manual hard rating."]'::jsonb,200),
         (9002,'I_stale',$1,102,'Stale issue','open',ARRAY[]::text[],0,now(),now(),'easy','heuristic',600,'heuristic','["Heuristic rating."]'::jsonb,60),
         (9006,'I_rating_manual',$1,106,'Rating manual issue','open',ARRAY[]::text[],0,now(),now(),'medium','heuristic',900,'manual','["Manual rating source."]'::jsonb,90)`,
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

    // Complete fetch: 9001 returned (labels say easy but manual difficulty/2000/200 preserved),
    // 9006 returned (hard classification ignored because rating_source is manual), 9002 absent -> closed.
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
        ],
        hasNextPage: false,
        nextCursor: null,
      },
    ]);
    await runner.run("sync-issues", { repoId: seeded.id });
    const manualRows = await handle.pool.query(
      `SELECT github_id::text AS gid, difficulty::text AS d, difficulty_source::text AS s,
         rating, rating_source::text AS rs, rating_reasons, points
       FROM issues WHERE github_id IN (9001, 9006) ORDER BY github_id`,
    );
    expect(manualRows.rows).toEqual([
      {
        gid: "9001",
        d: "hard",
        s: "manual",
        rating: 2000,
        rs: "manual",
        rating_reasons: ["Manual hard rating."],
        points: 200,
      },
      {
        gid: "9006",
        d: "medium",
        s: "heuristic",
        rating: 900,
        rs: "manual",
        rating_reasons: ["Manual rating source."],
        points: 90,
      },
    ]);
    stale = await handle.pool.query(
      "SELECT state::text AS state FROM issues WHERE github_id = 9002",
    );
    expect((stale.rows[0] as { state: string }).state).toBe("closed");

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

  it("discover-repos: gates filter, only hidden candidates written, rerun identical", async () => {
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
    expect(stats.itemsProcessed).toBe(1);
    const stateAfterFirst = await appState(handle);
    const row = await getRepoByFullName(handle.pool, "good/repo");
    expect(row?.status).toBe("hidden");

    await runner.run("discover-repos", {
      queries: ["topic:good-first-issue"],
      maxPagesPerQuery: 1,
      perPage: 100,
    });
    expect(await appState(handle)).toEqual(stateAfterFirst);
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

    const due = await listDueRepos(handle.pool, NOW, 100);
    const dueIds = due.map((r) => r.githubId.toString()).sort();
    expect(dueIds).toEqual(["301", "303", "304", "306"]);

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
    expect(stats.due).toBe(4);

    // Quota guard: below 20% remaining enqueues nothing.
    const before = (await jobRunStats(handle, "sync-repo")).length;
    fake.quota = { limit: 5000, remaining: 100 };
    const guarded = await runner.run("schedule-sync", { batchLimit: 100 });
    expect(guarded.quotaGuard).toBe(true);
    expect((await jobRunStats(handle, "sync-repo")).length).toBe(before);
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
      "INSERT INTO issues (github_id, node_id, repo_id, number, title, state, labels, comments_count, github_created_at, github_updated_at, difficulty, difficulty_source, rating, rating_source, rating_reasons, points) VALUES (9101,'I_gf',$1,1,'gf','open',ARRAY['good first issue'],0,now(),now(),'easy','heuristic',600,'heuristic','[]'::jsonb,60)",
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
