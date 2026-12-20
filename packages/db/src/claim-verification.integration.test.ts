import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import {
  abandonClaim,
  awardMergedClaim,
  CLAIM_EXPIRED_REASON,
  CLAIM_REJECTED_MERGED_BY_UNKNOWN,
  expireStaleClaims,
  listActiveClaimsForUser,
  listMergeEventsForAbuse,
  listReversalCandidates,
  listUserClaims,
  listVerificationUsers,
  markUserClaimsChecked,
  QueryInputError,
  recordAbuseFlag,
  rejectClaim,
  reverseAwardForClaim,
  startClaim,
} from "./queries";
import {
  auditLog,
  claims,
  emailDeliveries,
  issues,
  pointEvents,
  userNotifications,
  users,
} from "./schema";
import { openTestDatabase, resetTestData } from "./test-support/database";
import { createIssue, createRepo, createUser } from "./test-support/fixtures";

let handle: DatabaseHandle;

beforeAll(() => {
  handle = openTestDatabase();
});

beforeEach(async () => {
  await resetTestData(handle);
});

afterAll(async () => {
  await handle.close();
});

const NOW = new Date("2026-12-19T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

interface Fixture {
  userId: string;
  login: string;
  repoId: string;
  repoOwner: string;
  repoName: string;
  issueId: string;
  issueNumber: number;
  claimId: string;
}

async function activeClaim(
  options: {
    login?: string;
    rating?: number;
    claimedAt?: Date;
    repoOwner?: string;
    repoStars?: number;
    repoCreatedAt?: Date | null;
    issueState?: "open" | "closed";
  } = {},
): Promise<Fixture> {
  const suffix = crypto.randomUUID().slice(0, 8);
  const login = options.login ?? `alice-${suffix}`;
  const user = await createUser(handle, {
    login,
    githubId: BigInt(`9${Math.floor(Math.random() * 1e15)}`),
  });
  const repo = await createRepo(handle, {
    owner: options.repoOwner ?? `org-${suffix}`,
    name: `repo-${suffix}`,
    stars: options.repoStars ?? 100,
    githubCreatedAt:
      options.repoCreatedAt === undefined
        ? new Date(NOW.getTime() - 400 * DAY_MS)
        : options.repoCreatedAt,
  });
  const rating = options.rating ?? 1200;
  const issue = await createIssue(handle, repo.id, {
    rating,
    points: rating / 10,
    state: options.issueState ?? "open",
  });
  const claimedAt = options.claimedAt ?? NOW;
  const started = await startClaim(handle.db, {
    userId: user.id,
    issueId: issue.id,
    aiRatingEnabled: false,
    now: claimedAt,
  });
  if (started.kind !== "created" && started.kind !== "reactivated") {
    throw new Error(`unexpected startClaim result: ${started.kind}`);
  }
  return {
    userId: user.id,
    login,
    repoId: repo.id,
    repoOwner: repo.owner,
    repoName: repo.name,
    issueId: issue.id,
    issueNumber: issue.number,
    claimId: started.claim.id,
  };
}

function awardInput(
  fixture: Fixture,
  overrides: Partial<Parameters<typeof awardMergedClaim>[1]> = {},
): Parameters<typeof awardMergedClaim>[1] {
  return {
    claimId: fixture.claimId,
    userId: fixture.userId,
    prNodeId: `PR_${fixture.claimId}`,
    prNumber: 12,
    prUrl: `https://github.com/${fixture.repoOwner}/${fixture.repoName}/pull/12`,
    prAuthor: fixture.login,
    mergedBy: "maintainer",
    mergedAt: new Date(NOW.getTime() + 60 * 60 * 1000),
    additions: 10,
    deletions: 5,
    touchesTests: true,
    now: new Date(NOW.getTime() + 2 * 60 * 60 * 1000),
    ...overrides,
  };
}

describe("listVerificationUsers", () => {
  it("returns non-banned users with active claims oldest-checked first and supports the fast lane", async () => {
    const old = await activeClaim({ claimedAt: new Date(NOW.getTime() - 4 * DAY_MS) });
    const mid = await activeClaim({ claimedAt: new Date(NOW.getTime() - 3 * DAY_MS) });
    const newest = await activeClaim({ claimedAt: new Date(NOW.getTime() - 2 * DAY_MS) });
    const fast = await activeClaim({ claimedAt: new Date(NOW.getTime() - 60 * 60 * 1000) });
    const neverChecked = await activeClaim({ claimedAt: new Date(NOW.getTime() - 5 * DAY_MS) });
    const banned = await activeClaim({ claimedAt: new Date(NOW.getTime() - 6 * DAY_MS) });
    await handle.db
      .update(users)
      .set({ bannedAt: new Date(NOW.getTime() - DAY_MS) })
      .where(eq(users.id, banned.userId));
    const mergedOnly = await activeClaim({ claimedAt: new Date(NOW.getTime() - 7 * DAY_MS) });
    await handle.db
      .update(claims)
      .set({ status: "merged", resolvedPrNodeId: "PR_merged" })
      .where(eq(claims.id, mergedOnly.claimId));

    await markUserClaimsChecked(handle.db, {
      userId: old.userId,
      now: new Date(NOW.getTime() - 10 * 60 * 1000),
    });
    await markUserClaimsChecked(handle.db, {
      userId: mid.userId,
      now: new Date(NOW.getTime() - 8 * 60 * 1000),
    });
    await markUserClaimsChecked(handle.db, {
      userId: newest.userId,
      now: new Date(NOW.getTime() - 6 * 60 * 1000),
    });
    await markUserClaimsChecked(handle.db, {
      userId: fast.userId,
      now: new Date(NOW.getTime() - 4 * 60 * 1000),
    });

    const batch = await listVerificationUsers(handle.db, { now: NOW, fastLane: false, limit: 10 });
    expect(batch.map((user) => user.userId)).toEqual([
      neverChecked.userId,
      old.userId,
      mid.userId,
      newest.userId,
      fast.userId,
    ]);
    expect(batch.find((user) => user.userId === neverChecked.userId)?.claimsCheckedAt).toBeNull();

    const fastLane = await listVerificationUsers(handle.db, {
      now: NOW,
      fastLane: true,
      limit: 10,
    });
    expect(fastLane.map((user) => user.userId)).toEqual([fast.userId]);

    const limited = await listVerificationUsers(handle.db, { now: NOW, fastLane: false, limit: 2 });
    expect(limited.map((user) => user.userId)).toEqual([neverChecked.userId, old.userId]);

    expect(await markUserClaimsChecked(handle.db, { userId: crypto.randomUUID(), now: NOW })).toBe(
      false,
    );
    await expect(
      listVerificationUsers(handle.db, { now: NOW, fastLane: false, limit: 0 }),
    ).rejects.toBeInstanceOf(QueryInputError);
  });
});

describe("claim verification data and awarding", () => {
  it("lists active claims with issue and repository facts", async () => {
    const fixture = await activeClaim({ claimedAt: new Date(NOW.getTime() - 5000) });
    const active = await listActiveClaimsForUser(handle.db, { userId: fixture.userId });
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      claimId: fixture.claimId,
      issueId: fixture.issueId,
      issueNumber: fixture.issueNumber,
      issueState: "open",
      repoFullName: `${fixture.repoOwner}/${fixture.repoName}`,
      pointsAtClaim: 120,
    });
  });

  it("awards frozen points once, keeps frozen values after an issue rating edit and is idempotent", async () => {
    const fixture = await activeClaim();
    // Editing the issue after the claim must not change what gets awarded.
    await handle.db
      .update(issues)
      .set({ rating: 2000, points: 200, ratingSource: "manual" })
      .where(eq(issues.id, fixture.issueId));

    const first = await awardMergedClaim(handle.db, awardInput(fixture));
    expect(first.kind).toBe("awarded");
    if (first.kind !== "awarded") throw new Error("expected awarded");
    // Frozen 120 points + tests multiplier 6/5 = 144.
    expect(first.points).toBe(144);

    const events = await handle.db
      .select()
      .from(pointEvents)
      .where(eq(pointEvents.userId, fixture.userId));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      reason: "merged_pr",
      points: 144,
      claimId: fixture.claimId,
      prNodeId: `PR_${fixture.claimId}`,
    });

    const [claim] = await handle.db.select().from(claims).where(eq(claims.id, fixture.claimId));
    expect(claim).toMatchObject({
      status: "merged",
      pointsAtClaim: 120,
      ratingAtClaim: 1200,
      statusReason: null,
      resolvedPrNodeId: `PR_${fixture.claimId}`,
      resolvedPrUrl: `https://github.com/${fixture.repoOwner}/${fixture.repoName}/pull/12`,
      resolvedPrNumber: 12,
    });
    // Frozen claim values survived the issue edit.
    expect(claim?.ratingAtClaim).toBe(1200);

    const repeated = await awardMergedClaim(handle.db, awardInput(fixture));
    expect(repeated.kind).toBe("already_awarded");
    if (repeated.kind !== "already_awarded") throw new Error("expected already_awarded");
    expect(repeated.eventId).toBe(first.eventId);
    expect(repeated.points).toBe(144);
    expect((await handle.db.select().from(pointEvents)).length).toBe(1);

    const listed = await listUserClaims(handle.db, { userId: fixture.userId });
    expect(listed.items[0]).toMatchObject({
      status: "merged",
      resolvedPrNodeId: `PR_${fixture.claimId}`,
      resolvedPrUrl: `https://github.com/${fixture.repoOwner}/${fixture.repoName}/pull/12`,
      resolvedPrNumber: 12,
    });
  });

  it("records decoration inputs in award meta and creates one notification and optional email", async () => {
    const fixture = await activeClaim({ repoStars: 120, rating: 1200 });
    await handle.db
      .update(users)
      .set({ email: "award@example.com", emailNotifications: true })
      .where(eq(users.id, fixture.userId));

    const awarded = await awardMergedClaim(
      handle.db,
      awardInput(fixture, { siteUrl: "https://osquest.example/" }),
    );
    expect(awarded.kind).toBe("awarded");
    if (awarded.kind !== "awarded") throw new Error("expected awarded");

    const [event] = await handle.db
      .select()
      .from(pointEvents)
      .where(eq(pointEvents.id, awarded.eventId));
    expect(event?.meta).toMatchObject({
      repoFullName: `${fixture.repoOwner}/${fixture.repoName}`,
      repoLanguage: null,
      repoStars: 120,
      ratingAtClaim: 1200,
      prNumber: 12,
    });
    expect(typeof (event?.meta as { repoListedAt?: unknown } | undefined)?.repoListedAt).toBe(
      "string",
    );

    const notifications = await handle.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.userId, fixture.userId));
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      kind: "points_awarded",
      dedupeKey: `points_awarded:${awarded.eventId}`,
      title: "+144 points",
      href: "/points",
    });

    const emails = await handle.db.select().from(emailDeliveries);
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({
      key: `points_awarded:${awarded.eventId}`,
      kind: "points_awarded",
      recipient: "award@example.com",
      status: "pending",
    });
    expect(emails[0]?.text).toContain("https://osquest.example/points");

    // Repeating the award never duplicates notification or email rows.
    const repeated = await awardMergedClaim(
      handle.db,
      awardInput(fixture, { siteUrl: "https://osquest.example/" }),
    );
    expect(repeated.kind).toBe("already_awarded");
    expect((await handle.db.select().from(userNotifications)).length).toBe(1);
    expect((await handle.db.select().from(emailDeliveries)).length).toBe(1);

    const muted = await activeClaim({ rating: 1200 });
    await handle.db
      .update(users)
      .set({ email: "muted@example.com", emailNotifications: false })
      .where(eq(users.id, muted.userId));
    const mutedAward = await awardMergedClaim(
      handle.db,
      awardInput(muted, { siteUrl: "https://osquest.example/" }),
    );
    expect(mutedAward.kind).toBe("awarded");
    expect(
      (
        await handle.db
          .select()
          .from(userNotifications)
          .where(eq(userNotifications.userId, muted.userId))
      ).length,
    ).toBe(1);
    expect((await handle.db.select().from(emailDeliveries)).length).toBe(1);
  });

  it("emits exactly one ledger row when three verifies run concurrently", async () => {
    const fixture = await activeClaim();
    const results = await Promise.all([
      awardMergedClaim(handle.db, awardInput(fixture)),
      awardMergedClaim(handle.db, awardInput(fixture)),
      awardMergedClaim(handle.db, awardInput(fixture)),
    ]);
    const kinds = results.map((result) => result.kind).sort();
    expect(kinds).toEqual(["already_awarded", "already_awarded", "awarded"]);

    const events = await handle.db
      .select()
      .from(pointEvents)
      .where(
        and(
          eq(pointEvents.userId, fixture.userId),
          eq(pointEvents.reason, "merged_pr"),
          eq(pointEvents.prNodeId, `PR_${fixture.claimId}`),
        ),
      );
    expect(events).toHaveLength(1);
    expect(events[0]?.points).toBe(144);
  });

  it("records a blocked award as a rejected claim with reason code and audit entry", async () => {
    const fixture = await activeClaim({ repoOwner: "owner-self" });
    // The user is also the repository owner, so core blocks AUTHOR_IS_OWNER.
    await handle.db.update(users).set({ login: "owner-self" }).where(eq(users.id, fixture.userId));
    const fixtureInput = awardInput(fixture, { prAuthor: "owner-self" });

    const result = await awardMergedClaim(handle.db, fixtureInput);
    expect(result.kind).toBe("rejected");
    if (result.kind !== "rejected") throw new Error("expected rejected");
    expect(result.reasonCode).toBe("AUTHOR_IS_OWNER");

    const [claim] = await handle.db.select().from(claims).where(eq(claims.id, fixture.claimId));
    expect(claim).toMatchObject({
      status: "rejected",
      statusReason: "AUTHOR_IS_OWNER",
      resolvedPrNodeId: fixtureInput.prNodeId,
      resolvedPrUrl: fixtureInput.prUrl,
      resolvedPrNumber: 12,
    });
    expect(await handle.db.select().from(pointEvents)).toEqual([]);
    const audits = await handle.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "claim.rejected"));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.target).toBe(fixture.claimId);
    expect(audits[0]?.meta).toMatchObject({ reasonCode: "AUTHOR_IS_OWNER" });

    const repeated = await awardMergedClaim(handle.db, fixtureInput);
    expect(repeated.kind).toBe("claim_not_active");
  });

  it("rejects an active claim for a pre-award reason code idempotently", async () => {
    const fixture = await activeClaim();
    const input = {
      claimId: fixture.claimId,
      userId: fixture.userId,
      reasonCode: CLAIM_REJECTED_MERGED_BY_UNKNOWN,
      prNodeId: `PR_${fixture.claimId}`,
      prNumber: 12,
      prUrl: `https://github.com/${fixture.repoOwner}/${fixture.repoName}/pull/12`,
      reasons: ["mergedBy is missing"],
      now: NOW,
    };
    const first = await rejectClaim(handle.db, input);
    expect(first).toEqual({
      kind: "rejected",
      claimId: fixture.claimId,
      reasonCode: CLAIM_REJECTED_MERGED_BY_UNKNOWN,
    });
    const repeat = await rejectClaim(handle.db, input);
    expect(repeat).toEqual({
      kind: "already_rejected",
      claimId: fixture.claimId,
      reasonCode: CLAIM_REJECTED_MERGED_BY_UNKNOWN,
    });
    const [claim] = await handle.db.select().from(claims).where(eq(claims.id, fixture.claimId));
    expect(claim?.status).toBe("rejected");
    expect(claim?.statusReason).toBe(CLAIM_REJECTED_MERGED_BY_UNKNOWN);
    expect(await rejectClaim(handle.db, { ...input, userId: crypto.randomUUID() })).toEqual({
      kind: "claim_not_found",
    });
  });

  it("clamps an award to the monthly per-repo cap using the current UTC month only", async () => {
    const fixture = await activeClaim();
    const sameRepoIssue = await createIssue(handle, fixture.repoId, {
      rating: 1200,
      points: 120,
    });
    const started = await startClaim(handle.db, {
      userId: fixture.userId,
      issueId: sameRepoIssue.id,
      aiRatingEnabled: false,
      now: NOW,
    });
    if (started.kind !== "created") throw new Error("expected created claim");
    const second = { ...fixture, claimId: started.claim.id, issueId: sameRepoIssue.id };

    // 1180 already awarded this month in the same repo, plus a big event last month
    // that must not count.
    await handle.db.insert(pointEvents).values([
      {
        userId: fixture.userId,
        claimId: fixture.claimId,
        prNodeId: "PR_prev_month",
        prUrl: "https://github.com/example/prev/pull/1",
        points: 500,
        reason: "merged_pr",
        createdAt: new Date("2026-11-15T00:00:00.000Z"),
      },
      {
        userId: fixture.userId,
        claimId: fixture.claimId,
        prNodeId: "PR_same_month",
        prUrl: "https://github.com/example/same/pull/2",
        points: 1180,
        reason: "merged_pr",
        createdAt: new Date("2026-12-05T00:00:00.000Z"),
      },
    ]);

    const result = await awardMergedClaim(handle.db, awardInput(second));
    expect(result.kind).toBe("awarded");
    if (result.kind !== "awarded") throw new Error("expected awarded");
    // 120 frozen + tests 6/5 = 144, clamped to remaining cap (1200 - 1180) = 20.
    expect(result.points).toBe(20);

    // Another claim in the same month/repo is now blocked by the cap.
    const thirdIssue = await createIssue(handle, fixture.repoId, { rating: 1200, points: 120 });
    const thirdStarted = await startClaim(handle.db, {
      userId: fixture.userId,
      issueId: thirdIssue.id,
      aiRatingEnabled: false,
      now: NOW,
    });
    if (thirdStarted.kind !== "created") throw new Error("expected created claim");
    const blocked = await awardMergedClaim(handle.db, {
      ...awardInput(second),
      claimId: thirdStarted.claim.id,
      prNodeId: "PR_third",
    });
    expect(blocked.kind).toBe("rejected");
    if (blocked.kind !== "rejected") throw new Error("expected rejected");
    expect(blocked.reasonCode).toBe("MONTHLY_REPO_CAP_REACHED");
  });

  it("does not award banned users and treats unknown claims as not found", async () => {
    const fixture = await activeClaim();
    await handle.db
      .update(users)
      .set({ bannedAt: new Date(NOW.getTime() - 1000) })
      .where(eq(users.id, fixture.userId));
    expect((await awardMergedClaim(handle.db, awardInput(fixture))).kind).toBe("user_banned");
    expect(await handle.db.select().from(pointEvents)).toEqual([]);
    expect(
      (
        await awardMergedClaim(handle.db, {
          ...awardInput(fixture),
          claimId: crypto.randomUUID(),
        })
      ).kind,
    ).toBe("claim_not_found");
  });
});

describe("claim expiry", () => {
  it("expires active claims after 30 days with a reason code and is a no-op on repeat", async () => {
    const old = await activeClaim({ claimedAt: new Date(NOW.getTime() - 31 * DAY_MS) });
    const exact = await activeClaim({ claimedAt: new Date(NOW.getTime() - 30 * DAY_MS) });
    const recent = await activeClaim({ claimedAt: new Date(NOW.getTime() - 29 * DAY_MS) });
    const merged = await activeClaim({ claimedAt: new Date(NOW.getTime() - 40 * DAY_MS) });
    await handle.db
      .update(claims)
      .set({ status: "merged", resolvedPrNodeId: "PR_done" })
      .where(eq(claims.id, merged.claimId));
    const abandoned = await activeClaim({ claimedAt: new Date(NOW.getTime() - 40 * DAY_MS) });
    await abandonClaim(handle.db, { userId: abandoned.userId, issueId: abandoned.issueId });

    const result = await expireStaleClaims(handle.db, { now: NOW });
    expect(result.expiredCount).toBe(2);
    expect([...result.claimIds].sort()).toEqual([old.claimId, exact.claimId].sort());

    const rows = await handle.db.select().from(claims);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(old.claimId)).toMatchObject({
      status: "expired",
      statusReason: CLAIM_EXPIRED_REASON,
    });
    expect(byId.get(exact.claimId)?.status).toBe("expired");
    expect(byId.get(recent.claimId)?.status).toBe("active");
    expect(byId.get(recent.claimId)?.statusReason).toBeNull();
    expect(byId.get(merged.claimId)?.status).toBe("merged");
    expect(byId.get(abandoned.claimId)?.status).toBe("abandoned");

    const repeated = await expireStaleClaims(handle.db, { now: NOW });
    expect(repeated).toEqual({ expiredCount: 0, claimIds: [] });

    // Reactivating an expired claim clears the old expiry reason and resolved PR fields.
    const reactivated = await startClaim(handle.db, {
      userId: old.userId,
      issueId: old.issueId,
      aiRatingEnabled: false,
      now: NOW,
    });
    expect(reactivated.kind).toBe("reactivated");
    if (reactivated.kind !== "reactivated") throw new Error("expected reactivated");
    expect(reactivated.claim.statusReason).toBeNull();
    expect(reactivated.claim.resolvedPrNodeId).toBeNull();
    expect(reactivated.claim.resolvedPrUrl).toBeNull();
    expect(reactivated.claim.resolvedPrNumber).toBeNull();
  });
});

describe("reversals", () => {
  it("writes a single negative revert row matched to the awarded points and excludes reversed claims", async () => {
    const fixture = await activeClaim();
    const awarded = await awardMergedClaim(handle.db, awardInput(fixture));
    if (awarded.kind !== "awarded") throw new Error("expected awarded");

    const since = new Date(NOW.getTime() - 60 * DAY_MS);
    const candidates = await listReversalCandidates(handle.db, { since, limit: 10 });
    expect(candidates.items.map((item) => item.claimId)).toEqual([fixture.claimId]);
    expect(candidates.nextCursor).toBeNull();
    expect(candidates.items[0]).toMatchObject({
      userId: fixture.userId,
      issueNumber: fixture.issueNumber,
      issueState: "open",
      repoFullName: `${fixture.repoOwner}/${fixture.repoName}`,
      prNodeId: `PR_${fixture.claimId}`,
      prNumber: 12,
      pointsAtClaim: 120,
    });

    const reversed = await reverseAwardForClaim(handle.db, {
      claimId: fixture.claimId,
      cause: "reopened",
      now: new Date(NOW.getTime() + 3 * DAY_MS),
    });
    expect(reversed.kind).toBe("reversed");
    if (reversed.kind !== "reversed") throw new Error("expected reversed");
    expect(reversed.points).toBe(-144);
    expect(reversed.cause).toBe("reopened");

    const events = await handle.db
      .select()
      .from(pointEvents)
      .where(eq(pointEvents.userId, fixture.userId));
    expect(events).toHaveLength(2);
    const revert = events.find((event) => event.reason === "revert");
    expect(revert).toMatchObject({
      points: -144,
      prNodeId: `PR_${fixture.claimId}`,
      claimId: fixture.claimId,
      reason: "revert",
    });
    expect(revert?.meta).toMatchObject({
      kind: "reversal",
      cause: "reopened",
      originalReason: "merged_pr",
      originalPoints: 144,
      originalEventId: awarded.eventId,
    });
    const total = await handle.db
      .select({ sum: sql<string>`coalesce(sum(${pointEvents.points}), 0)::text` })
      .from(pointEvents)
      .where(eq(pointEvents.userId, fixture.userId));
    expect(total[0]?.sum).toBe("0");

    const repeated = await reverseAwardForClaim(handle.db, {
      claimId: fixture.claimId,
      cause: "reopened",
      now: new Date(NOW.getTime() + 4 * DAY_MS),
    });
    expect(repeated).toEqual({
      kind: "already_reversed",
      claimId: fixture.claimId,
      eventId: reversed.eventId,
    });
    expect(
      (await handle.db.select().from(pointEvents).where(eq(pointEvents.reason, "revert"))).length,
    ).toBe(1);
    expect((await listReversalCandidates(handle.db, { since, limit: 10 })).items).toEqual([]);
    const audits = await handle.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "claim.award_reversed"));
    expect(audits).toHaveLength(1);

    // The claim stays merged; the ledger carries the reversal.
    const [claim] = await handle.db.select().from(claims).where(eq(claims.id, fixture.claimId));
    expect(claim?.status).toBe("merged");
  });

  it("paginates reversal candidates and skips non-merged claims", async () => {
    const first = await activeClaim();
    const second = await activeClaim();
    const activeOnly = await activeClaim();
    await awardMergedClaim(handle.db, awardInput(first, { now: new Date(NOW.getTime() + 1000) }));
    await awardMergedClaim(handle.db, awardInput(second, { now: new Date(NOW.getTime() + 2000) }));
    const since = new Date(NOW.getTime() - 60 * DAY_MS);

    const page1 = await listReversalCandidates(handle.db, { since, limit: 1 });
    expect(page1.items).toHaveLength(1);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await listReversalCandidates(handle.db, {
      since,
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items).toHaveLength(1);
    expect([page1.items[0]?.claimId, page2.items[0]?.claimId].sort()).toEqual(
      [first.claimId, second.claimId].sort(),
    );
    expect(
      (await listReversalCandidates(handle.db, { since, limit: 10 })).items.map((i) => i.claimId),
    ).not.toContain(activeOnly.claimId);

    // Too old for the 60-day lookback.
    expect(
      (await listReversalCandidates(handle.db, { since: new Date(), limit: 10 })).items,
    ).toEqual([]);

    expect(
      (
        await reverseAwardForClaim(handle.db, {
          claimId: activeOnly.claimId,
          cause: "reverted",
          now: NOW,
        })
      ).kind,
    ).toBe("not_merged");
    expect(
      (
        await reverseAwardForClaim(handle.db, {
          claimId: crypto.randomUUID(),
          cause: "reverted",
          now: NOW,
        })
      ).kind,
    ).toBe("not_found");
  });
});

describe("anti-abuse hooks", () => {
  it("flags users without banning them, lists related merge events and accumulates reason codes", async () => {
    const alice = await createUser(handle, { login: "alice-abuse" });
    const bob = await createUser(handle, { login: "bob-abuse" });
    const carol = await createUser(handle, { login: "carol-abuse" });
    const since = new Date(NOW.getTime() - 90 * DAY_MS);
    await handle.db.insert(pointEvents).values([
      {
        userId: alice.id,
        prNodeId: "PR_own",
        prUrl: "https://example.invalid/own",
        points: 10,
        reason: "merged_pr",
        meta: { prAuthor: "alice-abuse", mergedBy: "bob-abuse" },
        createdAt: new Date(NOW.getTime() - 1000),
      },
      {
        userId: bob.id,
        prNodeId: "PR_by_alice",
        prUrl: "https://example.invalid/by-alice",
        points: 10,
        reason: "merged_pr",
        meta: { prAuthor: "ALICE-ABUSE", mergedBy: "bob-abuse" },
        createdAt: new Date(NOW.getTime() - 2000),
      },
      {
        userId: carol.id,
        prNodeId: "PR_merged_by_alice",
        prUrl: "https://example.invalid/merged-by-alice",
        points: 10,
        reason: "merged_pr",
        meta: { prAuthor: "bob-abuse", mergedBy: "Alice-Abuse" },
        createdAt: new Date(NOW.getTime() - 3000),
      },
      {
        userId: carol.id,
        prNodeId: "PR_unrelated",
        prUrl: "https://example.invalid/unrelated",
        points: 10,
        reason: "merged_pr",
        meta: { prAuthor: "carol-abuse", mergedBy: "dave" },
        createdAt: new Date(NOW.getTime() - 4000),
      },
      {
        userId: alice.id,
        prNodeId: "PR_old",
        prUrl: "https://example.invalid/old",
        points: 10,
        reason: "merged_pr",
        meta: { prAuthor: "alice-abuse", mergedBy: "bob-abuse" },
        createdAt: new Date(NOW.getTime() - 200 * DAY_MS),
      },
      {
        userId: alice.id,
        prNodeId: "PR_revert",
        prUrl: "https://example.invalid/revert",
        points: -10,
        reason: "revert",
        meta: { kind: "reversal" },
        createdAt: new Date(NOW.getTime() - 500),
      },
    ]);

    const events = await listMergeEventsForAbuse(handle.db, {
      userId: alice.id,
      login: "alice-abuse",
      since,
    });
    expect(events.map((event) => event.eventId).length).toBe(3);
    expect(events.map((event) => event.points)).toEqual([10, 10, 10]);
    expect(events.map((event) => event.prAuthor)).toContain("ALICE-ABUSE");
    expect(events.some((event) => event.prAuthor === "carol-abuse")).toBe(false);

    const flag = await recordAbuseFlag(handle.db, {
      userId: alice.id,
      reason: "reciprocal_pair:alice-abuse,bob-abuse",
      details: { source: "detectReciprocalPairs" },
      now: NOW,
    });
    expect(flag).toEqual({ kind: "flagged", alreadyFlagged: false });
    const later = new Date(NOW.getTime() + DAY_MS);
    const second = await recordAbuseFlag(handle.db, {
      userId: alice.id,
      reason: "burst_farming",
      details: { mergeCount: 5 },
      now: later,
    });
    expect(second).toEqual({ kind: "flagged", alreadyFlagged: true });

    const [user] = await handle.db.select().from(users).where(eq(users.id, alice.id));
    expect(user?.bannedAt).toBeNull();
    expect(user?.abuseFlaggedAt?.getTime()).toBe(NOW.getTime());
    expect(user?.abuseFlagReason).toBe("reciprocal_pair:alice-abuse,bob-abuse;burst_farming");

    const audits = await handle.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "user.abuse_flagged"));
    expect(audits).toHaveLength(2);
    expect(audits[0]?.meta).toMatchObject({
      reason: "reciprocal_pair:alice-abuse,bob-abuse",
      alreadyFlagged: false,
    });

    expect(
      await recordAbuseFlag(handle.db, {
        userId: crypto.randomUUID(),
        reason: "burst_farming",
        now: NOW,
      }),
    ).toEqual({ kind: "user_not_found" });
  });
});
