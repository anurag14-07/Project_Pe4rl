import type { DatabaseHandle } from "@osquest/db";
import { startClaim } from "@osquest/db";
import {
  openTestDatabase,
  resetTestData,
  resolveSafeTestDatabaseUrl,
} from "@osquest/db/test-support";
import type { MergedPrFacts } from "@osquest/github";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RateLimitedSignal } from "../github-port";
import { createRuntime } from "../runtime";
import {
  FakeGitHub,
  makeIssueState,
  makeMergedPrFacts,
  makeMergedPrsResult,
  makePullRequestState,
  makeRevertDetection,
} from "../testing/fake-github";

let hasTestDb = true;
try {
  resolveSafeTestDatabaseUrl();
} catch {
  hasTestDb = false;
}

const NOW = new Date("2026-12-17T12:00:00Z");
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

let nextGithubId = 700_000_000_000n;
function nextBigIntString(): string {
  nextGithubId += 1n;
  return nextGithubId.toString();
}

function makeRuntime(handle: DatabaseHandle, fake: FakeGitHub) {
  return createRuntime({
    pool: handle.pool,
    db: handle.db,
    github: fake,
    logger: pino({ level: "silent" }),
    boss: null,
    now: () => new Date(NOW),
    fetchFn: (async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch,
    siteUrl: "http://localhost:3000",
    revalidateSecret: "test-revalidate-secret-0123456789",
    isDev: true,
  });
}

interface UserFixture {
  userId: string;
  login: string;
}

async function seedUser(handle: DatabaseHandle, login?: string): Promise<UserFixture> {
  const name = login ?? `alice-${crypto.randomUUID().slice(0, 8)}`;
  const result = await handle.pool.query<{ id: string }>(
    "INSERT INTO users (github_id, login) VALUES ($1::bigint, $2) RETURNING id::text AS id",
    [nextBigIntString(), name],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error("seedUser failed");
  return { userId: id, login: name };
}

interface RepoFixture {
  repoId: string;
  owner: string;
  name: string;
  fullName: string;
}

async function seedRepo(
  handle: DatabaseHandle,
  options: { owner?: string; name?: string; stars?: number; createdAt?: Date | null } = {},
): Promise<RepoFixture> {
  const suffix = crypto.randomUUID().slice(0, 8);
  const owner = options.owner ?? `org-${suffix}`;
  const name = options.name ?? `repo-${suffix}`;
  const fullName = `${owner}/${name}`;
  const createdAt =
    options.createdAt === undefined ? new Date("2024-01-01T00:00:00Z") : options.createdAt;
  const result = await handle.pool.query<{ id: string }>(
    `INSERT INTO repos (
       github_id, node_id, owner, name, full_name, stars, github_created_at,
       status, review_state, approved_at, listed_at
     ) VALUES ($1::bigint, $2, $3, $4, $5, $6::int, $7, 'listed', 'approved', $8, $8)
     RETURNING id::text AS id`,
    [
      nextBigIntString(),
      `R_${suffix}`,
      owner,
      name,
      fullName,
      options.stars ?? 500,
      createdAt,
      NOW,
    ],
  );
  const repoId = result.rows[0]?.id;
  if (repoId === undefined) throw new Error("seedRepo failed");
  return { repoId, owner, name, fullName };
}

async function seedIssue(
  handle: DatabaseHandle,
  repoId: string,
  options: { number?: number; rating?: number | undefined } = {},
): Promise<{ issueId: string; number: number }> {
  const number = options.number ?? Math.floor(Math.random() * 1_000_000) + 1;
  const rating = options.rating ?? 1200;
  const suffix = crypto.randomUUID().slice(0, 8);
  const createdAt = new Date("2024-01-01T00:00:00Z");
  const result = await handle.pool.query<{ id: string }>(
    `INSERT INTO issues (
       github_id, node_id, repo_id, number, title, state,
       github_created_at, github_updated_at, rating, rating_source, rating_state,
       rating_reasons, points, created_at
     ) VALUES (
       $1::bigint, $2, $3::uuid, $4::int, $5, 'open',
       $6, $6, $7::int, 'heuristic', 'rated', '["fixture"]'::jsonb, $8::int, $6
     ) RETURNING id::text AS id`,
    [
      nextBigIntString(),
      `I_${suffix}`,
      repoId,
      number,
      `Issue ${number}`,
      createdAt,
      rating,
      rating / 10,
    ],
  );
  const issueId = result.rows[0]?.id;
  if (issueId === undefined) throw new Error("seedIssue failed");
  return { issueId, number };
}

async function activeClaim(
  handle: DatabaseHandle,
  userId: string,
  issueId: string,
  claimedAt: Date,
): Promise<string> {
  const started = await startClaim(handle.db, {
    userId,
    issueId,
    aiRatingEnabled: false,
    now: claimedAt,
  });
  if (started.kind !== "created" && started.kind !== "reactivated") {
    throw new Error(`startClaim failed: ${started.kind}`);
  }
  return started.claim.id;
}

interface ClaimFixture {
  userId: string;
  login: string;
  repoId: string;
  repoOwner: string;
  repoName: string;
  repoFullName: string;
  claimId: string;
  issueId: string;
  issueNumber: number;
}

async function seedClaim(
  handle: DatabaseHandle,
  options: { claimedAt?: Date; login?: string; rating?: number } = {},
): Promise<ClaimFixture> {
  const user = await seedUser(handle, options.login);
  const repo = await seedRepo(handle);
  const issue = await seedIssue(handle, repo.repoId, { rating: options.rating });
  const claimId = await activeClaim(handle, user.userId, issue.issueId, options.claimedAt ?? NOW);
  return {
    userId: user.userId,
    login: user.login,
    repoId: repo.repoId,
    repoOwner: repo.owner,
    repoName: repo.name,
    repoFullName: repo.fullName,
    claimId,
    issueId: issue.issueId,
    issueNumber: issue.number,
  };
}

function mergedPrFor(
  claim: Pick<ClaimFixture, "repoOwner" | "repoName" | "repoFullName" | "issueNumber" | "login">,
  overrides: Partial<MergedPrFacts> & { readonly suffix?: string } = {},
): MergedPrFacts {
  const { suffix, ...factOverrides } = overrides;
  const base = makeMergedPrFacts();
  const number = factOverrides.number ?? 12;
  const tag = suffix ?? String(number);
  return makeMergedPrFacts({
    nodeId: `PR_${tag}`,
    number,
    authorLogin: claim.login,
    mergedAt: new Date(NOW.getTime() + HOUR_MS),
    mergedByLogin: "maintainer",
    additions: 12,
    deletions: 3,
    testsTouched: "yes",
    repository: {
      ...base.repository,
      fullName: claim.repoFullName,
      ownerLogin: claim.repoOwner,
      name: claim.repoName,
    },
    closingIssues: [{ number: claim.issueNumber, repoFullName: claim.repoFullName }],
    ...factOverrides,
  });
}

describe.skipIf(!hasTestDb)("claims verification jobs (integration)", () => {
  let handle: DatabaseHandle;
  let fake: FakeGitHub;
  let runtime: ReturnType<typeof makeRuntime>;

  beforeAll(() => {
    handle = openTestDatabase();
  });

  afterAll(async () => {
    await handle.close();
  });

  beforeEach(async () => {
    await resetTestData(handle);
    fake = new FakeGitHub();
    runtime = makeRuntime(handle, fake);
  });

  it("awards once across three concurrent verifies and keeps frozen points after issue edits", async () => {
    const fixture = await seedClaim(handle);
    fake.mergedPullRequests.set(
      fixture.login.toLowerCase(),
      makeMergedPrsResult([mergedPrFor(fixture)]),
    );

    const results = await Promise.all([
      runtime.runner.run("verify-claims", {}),
      runtime.runner.run("verify-claims", {}),
      runtime.runner.run("verify-claims", {}),
    ]);
    const awardedRuns = results.filter((stats) => (stats.awarded as number) === 1);
    expect(awardedRuns).toHaveLength(1);

    const events = await handle.pool.query(
      "SELECT points, reason::text AS reason, pr_node_id FROM point_events WHERE user_id = $1::uuid",
      [fixture.userId],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({ points: 144, reason: "merged_pr", pr_node_id: "PR_12" });

    const claimAfter = await handle.pool.query(
      `SELECT status::text AS status, rating_at_claim, points_at_claim, resolved_pr_node_id,
              resolved_pr_url, resolved_pr_number
       FROM claims WHERE id = $1::uuid`,
      [fixture.claimId],
    );
    expect(claimAfter.rows[0]).toMatchObject({
      status: "merged",
      rating_at_claim: 1200,
      points_at_claim: 120,
      resolved_pr_node_id: "PR_12",
      resolved_pr_url: `https://github.com/${fixture.repoFullName}/pull/12`,
      resolved_pr_number: 12,
    });

    // Editing the issue rating must not change frozen claim values or awarded points.
    await handle.pool.query("UPDATE issues SET rating = 1800, points = 180 WHERE id = $1::uuid", [
      fixture.issueId,
    ]);
    const rerun = await runtime.runner.run("verify-claims", {});
    expect(rerun.itemsProcessed).toBe(0);
    const eventsAfterEdit = await handle.pool.query(
      `SELECT COALESCE(SUM(points), 0)::int AS total, count(*)::int AS count
       FROM point_events WHERE user_id = $1::uuid`,
      [fixture.userId],
    );
    expect(eventsAfterEdit.rows[0]).toEqual({ total: 144, count: 1 });
    const claimStill = await handle.pool.query(
      "SELECT status::text AS status, rating_at_claim, points_at_claim FROM claims WHERE id = $1::uuid",
      [fixture.claimId],
    );
    expect(claimStill.rows[0]).toEqual({
      status: "merged",
      rating_at_claim: 1200,
      points_at_claim: 120,
    });
    const userChecked = await handle.pool.query(
      "SELECT claims_checked_at FROM users WHERE id = $1::uuid",
      [fixture.userId],
    );
    expect(
      (userChecked.rows[0] as { claims_checked_at: Date | null }).claims_checked_at,
    ).not.toBeNull();
  });

  it("rejects a qualifying merged PR whose mergedBy login is unknown", async () => {
    const fixture = await seedClaim(handle);
    fake.mergedPullRequests.set(
      fixture.login.toLowerCase(),
      makeMergedPrsResult([mergedPrFor(fixture, { mergedByLogin: null })]),
    );

    const stats = await runtime.runner.run("verify-claims", {});
    expect(stats.rejected).toBe(1);
    expect(stats.awarded).toBe(0);

    const claim = await handle.pool.query(
      `SELECT status::text AS status, status_reason, resolved_pr_node_id, resolved_pr_number
       FROM claims WHERE id = $1::uuid`,
      [fixture.claimId],
    );
    expect(claim.rows[0]).toEqual({
      status: "rejected",
      status_reason: "merged_by_unknown",
      resolved_pr_node_id: "PR_12",
      resolved_pr_number: 12,
    });
    const events = await handle.pool.query("SELECT id FROM point_events");
    expect(events.rows).toHaveLength(0);
    const audits = await handle.pool.query(
      "SELECT action, target, meta FROM audit_log WHERE action = 'claim.rejected'",
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]).toMatchObject({
      action: "claim.rejected",
      target: fixture.claimId,
      meta: { reasonCode: "merged_by_unknown", source: "verify-claims" },
    });

    await runtime.runner.run("verify-claims", {});
    const auditsAfter = await handle.pool.query(
      "SELECT id FROM audit_log WHERE action = 'claim.rejected'",
    );
    expect(auditsAfter.rows).toHaveLength(1);
  });

  it("fast lane checks only users with claims created in the last 24 hours", async () => {
    const recent = await seedClaim(handle, { claimedAt: new Date(NOW.getTime() - HOUR_MS) });
    const old = await seedClaim(handle, { claimedAt: new Date(NOW.getTime() - 5 * DAY_MS) });
    fake.mergedPullRequests.set(
      recent.login.toLowerCase(),
      makeMergedPrsResult([mergedPrFor(recent)]),
    );
    fake.mergedPullRequests.set(old.login.toLowerCase(), makeMergedPrsResult([mergedPrFor(old)]));

    const fastStats = await runtime.runner.run("verify-claims", { fastLane: true });
    expect(fastStats.awarded).toBe(1);
    expect(fastStats.fastLane).toBe(true);
    expect(fake.calls).toContain(`userMergedPullRequests:${recent.login}`);
    expect(fake.calls).not.toContain(`userMergedPullRequests:${old.login}`);

    const oldBefore = await handle.pool.query(
      "SELECT status::text AS status FROM claims WHERE id = $1::uuid",
      [old.claimId],
    );
    expect(oldBefore.rows[0]).toEqual({ status: "active" });

    const normalStats = await runtime.runner.run("verify-claims", {});
    expect(normalStats.awarded).toBe(1);
    expect(fake.calls).toContain(`userMergedPullRequests:${old.login}`);
    const oldAfter = await handle.pool.query(
      "SELECT status::text AS status FROM claims WHERE id = $1::uuid",
      [old.claimId],
    );
    expect(oldAfter.rows[0]).toEqual({ status: "merged" });
  });

  it("flags burst farming for admin review without banning", async () => {
    const user = await seedUser(handle);
    const repo = await seedRepo(handle);
    const prs: MergedPrFacts[] = [];
    for (let index = 1; index <= 5; index += 1) {
      const issue = await seedIssue(handle, repo.repoId, { number: index });
      await activeClaim(handle, user.userId, issue.issueId, NOW);
      const fixtureStub = {
        ...user,
        repoOwner: repo.owner,
        repoName: repo.name,
        repoFullName: repo.fullName,
        issueNumber: issue.number,
      };
      prs.push(mergedPrFor(fixtureStub, { number: 100 + index, suffix: `burst-${index}` }));
    }
    fake.mergedPullRequests.set(user.login.toLowerCase(), makeMergedPrsResult(prs));

    const stats = await runtime.runner.run("verify-claims", {});
    expect(stats.awarded).toBe(5);
    expect(stats.abuseFlagged).toBe(1);

    const row = await handle.pool.query(
      `SELECT abuse_flagged_at, abuse_flag_reason, banned_at
       FROM users WHERE id = $1::uuid`,
      [user.userId],
    );
    expect(row.rows[0]).toMatchObject({
      abuse_flag_reason: "burst_farming",
      banned_at: null,
    });
    expect((row.rows[0] as { abuse_flagged_at: Date | null }).abuse_flagged_at).not.toBeNull();
    const audits = await handle.pool.query(
      "SELECT action, target, meta FROM audit_log WHERE action = 'user.abuse_flagged'",
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]).toMatchObject({
      action: "user.abuse_flagged",
      target: user.userId,
      meta: { reason: "burst_farming", source: "anti-abuse" },
    });
  });

  it("flags reciprocal merge pairs for admin review without banning", async () => {
    const alice = await seedUser(handle);
    const bob = await seedUser(handle);
    const repo = await seedRepo(handle);
    const issue = await seedIssue(handle, repo.repoId);
    const claimId = await activeClaim(handle, alice.userId, issue.issueId, NOW);

    const insertEvent = async (
      userId: string,
      prNodeId: string,
      prAuthor: string,
      mergedBy: string,
    ): Promise<void> => {
      await handle.pool.query(
        `INSERT INTO point_events (user_id, pr_node_id, pr_url, points, reason, meta, created_at)
         VALUES ($1::uuid, $2, $3, 144, 'merged_pr', $4::jsonb, $5)`,
        [
          userId,
          prNodeId,
          `https://github.com/${repo.fullName}/pull/1`,
          JSON.stringify({ prAuthor, mergedBy }),
          new Date(NOW.getTime() - HOUR_MS),
        ],
      );
    };
    await insertEvent(alice.userId, "PR_hist_a1", alice.login, bob.login);
    await insertEvent(alice.userId, "PR_hist_a2", alice.login, bob.login);
    await insertEvent(bob.userId, "PR_hist_b1", bob.login, alice.login);
    await insertEvent(bob.userId, "PR_hist_b2", bob.login, alice.login);

    const fixtureStub = {
      ...alice,
      repoOwner: repo.owner,
      repoName: repo.name,
      repoFullName: repo.fullName,
      issueNumber: issue.number,
    };
    fake.mergedPullRequests.set(
      alice.login.toLowerCase(),
      makeMergedPrsResult([mergedPrFor(fixtureStub, { number: 55, suffix: "new" })]),
    );

    const stats = await runtime.runner.run("verify-claims", {});
    expect(stats.awarded).toBe(1);
    expect(stats.abuseFlagged).toBe(1);

    const aliceRow = await handle.pool.query(
      "SELECT abuse_flag_reason, banned_at FROM users WHERE id = $1::uuid",
      [alice.userId],
    );
    expect(aliceRow.rows[0]).toEqual({ abuse_flag_reason: "reciprocal_merges", banned_at: null });
    const bobRow = await handle.pool.query(
      "SELECT abuse_flag_reason, banned_at FROM users WHERE id = $1::uuid",
      [bob.userId],
    );
    expect(bobRow.rows[0]).toEqual({ abuse_flag_reason: null, banned_at: null });
    const audits = await handle.pool.query(
      "SELECT action, target, meta FROM audit_log WHERE action = 'user.abuse_flagged'",
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]).toMatchObject({
      target: alice.userId,
      meta: { reason: "reciprocal_merges" },
    });
    const merged = await handle.pool.query(
      "SELECT status::text AS status FROM claims WHERE id = $1::uuid",
      [claimId],
    );
    expect(merged.rows[0]).toEqual({ status: "merged" });
  });

  it("detect-reversals writes exactly one negative ledger row for a reverted PR and is idempotent", async () => {
    const fixture = await seedClaim(handle);
    const pr = mergedPrFor(fixture);
    fake.mergedPullRequests.set(fixture.login.toLowerCase(), makeMergedPrsResult([pr]));
    await runtime.runner.run("verify-claims", {});

    fake.issueStates.set(
      `${fixture.repoFullName}#${fixture.issueNumber}`.toLowerCase(),
      makeIssueState({ state: "closed" }),
    );
    fake.pullRequestStates.set(
      `${fixture.repoFullName}#${pr.number}`.toLowerCase(),
      makePullRequestState({ number: pr.number, state: "closed", merged: true }),
    );

    const clean = await runtime.runner.run("detect-reversals", {});
    expect(clean.candidates).toBe(1);
    expect(clean.reversed).toBe(0);
    expect(clean.unchanged).toBe(1);

    fake.revertDetections.set(
      `${fixture.repoFullName}#${pr.number}`.toLowerCase(),
      makeRevertDetection({
        reverted: true,
        revertPrNumber: 77,
        revertPrUrl: `https://github.com/${fixture.repoFullName}/pull/77`,
      }),
    );
    const first = await runtime.runner.run("detect-reversals", {});
    expect(first.reversed).toBe(1);

    const events = await handle.pool.query(
      `SELECT points, reason::text AS reason, meta, pr_node_id
       FROM point_events WHERE user_id = $1::uuid ORDER BY created_at, reason`,
      [fixture.userId],
    );
    expect(events.rows).toHaveLength(2);
    expect(events.rows[0]).toMatchObject({ points: 144, reason: "merged_pr", pr_node_id: "PR_12" });
    expect(events.rows[1]).toMatchObject({
      points: -144,
      reason: "revert",
      pr_node_id: "PR_12",
      meta: { cause: "reverted", originalReason: "merged_pr", originalPoints: 144 },
    });
    const totals = await handle.pool.query(
      "SELECT COALESCE(SUM(points), 0)::int AS total FROM point_events WHERE user_id = $1::uuid",
      [fixture.userId],
    );
    expect(totals.rows[0]).toEqual({ total: 0 });

    const second = await runtime.runner.run("detect-reversals", {});
    expect(second.candidates).toBe(0);
    expect(second.reversed).toBe(0);
    const eventsAfter = await handle.pool.query(
      "SELECT id FROM point_events WHERE user_id = $1::uuid",
      [fixture.userId],
    );
    expect(eventsAfter.rows).toHaveLength(2);
    const audits = await handle.pool.query(
      "SELECT id FROM audit_log WHERE action = 'claim.award_reversed'",
    );
    expect(audits.rows).toHaveLength(1);
    const claim = await handle.pool.query(
      "SELECT status::text AS status FROM claims WHERE id = $1::uuid",
      [fixture.claimId],
    );
    expect(claim.rows[0]).toEqual({ status: "merged" });
  });

  it("detect-reversals handles reopened issues, force-closed PRs and per-item errors", async () => {
    const reopened = await seedClaim(handle);
    const forceClosed = await seedClaim(handle);
    const failing = await seedClaim(handle);
    for (const fixture of [reopened, forceClosed, failing]) {
      const pr = mergedPrFor(fixture);
      fake.mergedPullRequests.set(fixture.login.toLowerCase(), makeMergedPrsResult([pr]));
    }
    await runtime.runner.run("verify-claims", {});

    const reopenedPr = mergedPrFor(reopened);
    fake.issueStates.set(
      `${reopened.repoFullName}#${reopened.issueNumber}`.toLowerCase(),
      makeIssueState({ state: "open", stateReason: "reopened" }),
    );
    // Reopened wins without calling PR state APIs.
    fake.issueStates.set(
      `${forceClosed.repoFullName}#${forceClosed.issueNumber}`.toLowerCase(),
      makeIssueState({ state: "closed" }),
    );
    fake.pullRequestStates.set(
      `${forceClosed.repoFullName}#${mergedPrFor(forceClosed).number}`.toLowerCase(),
      makePullRequestState({
        number: mergedPrFor(forceClosed).number,
        state: "closed",
        merged: false,
      }),
    );
    fake.issueStates.set(
      `${failing.repoFullName}#${failing.issueNumber}`.toLowerCase(),
      new Error("boom"),
    );

    const stats = await runtime.runner.run("detect-reversals", {});
    expect(stats.candidates).toBe(3);
    expect(stats.reversed).toBe(2);
    expect(stats.errors).toHaveLength(1);

    const causes = await handle.pool.query(
      `SELECT user_id::text AS user_id, meta->>'cause' AS cause
       FROM point_events WHERE reason = 'revert' ORDER BY cause`,
    );
    expect(causes.rows).toEqual([
      { user_id: forceClosed.userId, cause: "force_closed" },
      { user_id: reopened.userId, cause: "reopened" },
    ]);
    expect(
      fake.calls.some(
        (call) => call === `getPullRequestState:${reopened.repoFullName}#${reopenedPr.number}`,
      ),
    ).toBe(false);
  });

  it("expire-claims moves ONLY active claims older than 30 days to expired and is idempotent", async () => {
    const user = await seedUser(handle);
    const repo = await seedRepo(handle);
    const staleIssue = await seedIssue(handle, repo.repoId, { number: 1 });
    const freshIssue = await seedIssue(handle, repo.repoId, { number: 2 });
    const staleClaimId = await activeClaim(
      handle,
      user.userId,
      staleIssue.issueId,
      new Date(NOW.getTime() - 31 * DAY_MS),
    );
    const freshClaimId = await activeClaim(
      handle,
      user.userId,
      freshIssue.issueId,
      new Date(NOW.getTime() - 29 * DAY_MS),
    );

    const first = await runtime.runner.run("expire-claims", {});
    expect(first.expiredCount).toBe(1);
    expect(first.claimIds).toEqual([staleClaimId]);

    const rows = await handle.pool.query(
      `SELECT id::text AS id, status::text AS status, status_reason
       FROM claims WHERE id = ANY($1::uuid[]) ORDER BY status`,
      [[staleClaimId, freshClaimId]],
    );
    expect(rows.rows).toEqual(
      expect.arrayContaining([
        { id: staleClaimId, status: "expired", status_reason: "stale_no_linked_pr" },
        { id: freshClaimId, status: "active", status_reason: null },
      ]),
    );

    const second = await runtime.runner.run("expire-claims", {});
    expect(second.expiredCount).toBe(0);
    expect(second.claimIds).toEqual([]);
  });

  it("records per-user failures and continues with the rest of the batch", async () => {
    const failing = await seedClaim(handle);
    const healthy = await seedClaim(handle);
    fake.mergedPullRequests.set(failing.login.toLowerCase(), new Error("github boom"));
    fake.mergedPullRequests.set(
      healthy.login.toLowerCase(),
      makeMergedPrsResult([mergedPrFor(healthy)]),
    );

    const stats = await runtime.runner.run("verify-claims", {});
    expect(stats.errors).toHaveLength(1);
    expect(stats.awarded).toBe(1);
    expect(stats.itemsProcessed).toBe(1);

    const claims = await handle.pool.query(
      `SELECT id::text AS id, status::text AS status FROM claims
       WHERE id = ANY($1::uuid[])`,
      [[failing.claimId, healthy.claimId]],
    );
    const byId = new Map(
      (claims.rows as Array<{ id: string; status: string }>).map((row) => [row.id, row.status]),
    );
    expect(byId.get(failing.claimId)).toBe("active");
    expect(byId.get(healthy.claimId)).toBe("merged");
    const checked = await handle.pool.query(
      "SELECT id::text AS id, claims_checked_at FROM users WHERE id = ANY($1::uuid[])",
      [[failing.userId, healthy.userId]],
    );
    for (const row of checked.rows as Array<{ claims_checked_at: Date | null }>) {
      expect(row.claims_checked_at).not.toBeNull();
    }
  });

  it("bubbles rate-limit signals so the runner can defer the job", async () => {
    const fixture = await seedClaim(handle);
    fake.mergedPullRequests.set(
      fixture.login.toLowerCase(),
      new RateLimitedSignal(new Date(NOW.getTime() + HOUR_MS), "graphql", "rate limited"),
    );

    await expect(runtime.runner.run("verify-claims", {})).rejects.toBeInstanceOf(RateLimitedSignal);
  });
});
