import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import {
  deleteAccount,
  deriveDeletedGitHubId,
  ensureDecorationCatalog,
  exportAccount,
  getAuthUserById,
  QueryInputError,
  startClaim,
} from "./queries";
import {
  accounts,
  auditLog,
  claims,
  decorations,
  emailDeliveries,
  pointEvents,
  sessions,
  submissions,
  userDecorations,
  userEquippedBadges,
  userEquippedFrames,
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

const NOW = new Date("2026-12-20T12:00:00.000Z");
const EMAIL = "owner@example.test";

async function seedFullAccount() {
  await ensureDecorationCatalog(handle.db);
  const user = await createUser(handle, {
    githubId: 555001n,
    login: "export-owner",
    name: "Export Owner",
    email: EMAIL,
    emailVerified: NOW,
    avatarUrl: "https://avatars.githubusercontent.com/u/555001",
    image: "https://avatars.githubusercontent.com/u/555001",
    role: "reviewer",
    abuseFlaggedAt: NOW,
    abuseFlagReason: "manual test flag",
    emailNotifications: true,
  });
  const repo = await createRepo(handle);
  const issue = await createIssue(handle, repo.id, { number: 42 });
  const [claim] = await handle.db
    .insert(claims)
    .values({
      userId: user.id,
      issueId: issue.id,
      difficultyAtClaim: "medium",
      ratingAtClaim: 1200,
      pointsAtClaim: 120,
      claimedAt: NOW,
      status: "active",
    })
    .returning();
  if (claim === undefined) throw new Error("claim fixture missing");
  const [event] = await handle.db
    .insert(pointEvents)
    .values({
      userId: user.id,
      claimId: claim.id,
      prNodeId: "PR_account_1",
      prUrl: "https://github.com/acme/widget/pull/1",
      points: 120,
      reason: "merged_pr",
      meta: { repoFullName: `${repo.owner}/${repo.name}`, prNumber: 1 },
      createdAt: NOW,
    })
    .returning();
  if (event === undefined) throw new Error("point event fixture missing");
  const [submission] = await handle.db
    .insert(submissions)
    .values({
      submittedBy: user.id,
      repoUrl: `https://github.com/${repo.owner}/${repo.name}`,
      owner: repo.owner,
      name: repo.name,
      pitch: "A useful project for contributors.",
      submitterIsOwner: false,
      submitterDeclaredMaintainer: false,
      status: "pending",
    })
    .returning();
  if (submission === undefined) throw new Error("submission fixture missing");

  await handle.db.insert(accounts).values({
    provider: "github",
    providerAccountId: "555001",
    userId: user.id,
    type: "oauth",
    scope: "read:user",
  });
  const [session] = await handle.db
    .insert(sessions)
    .values({
      sessionToken: "secret-session-token-value",
      userId: user.id,
      expires: new Date(NOW.getTime() + 86_400_000),
    })
    .returning();
  if (session === undefined) throw new Error("session fixture missing");

  await handle.db.insert(userNotifications).values({
    userId: user.id,
    kind: "points_awarded",
    dedupeKey: `points_awarded:${event.id}`,
    title: "+120 points",
    body: "Merged a PR.",
    href: "/points",
    payload: { eventId: event.id },
  });

  const frame = (
    await handle.db.select().from(decorations).where(eq(decorations.kind, "frame")).limit(1)
  )[0];
  const badge = (
    await handle.db.select().from(decorations).where(eq(decorations.kind, "badge")).limit(1)
  )[0];
  if (frame === undefined || badge === undefined) throw new Error("decoration fixtures missing");
  await handle.db.insert(userDecorations).values([
    { userId: user.id, decorationId: frame.id, awardedAt: NOW },
    { userId: user.id, decorationId: badge.id, awardedAt: NOW },
  ]);
  await handle.db.insert(userEquippedFrames).values({ userId: user.id, decorationId: frame.id });
  await handle.db
    .insert(userEquippedBadges)
    .values({ userId: user.id, slot: 1, decorationId: badge.id });

  await handle.db.insert(emailDeliveries).values([
    {
      key: `decoration_unlocked:${user.id}:${frame.key}`,
      kind: "decoration_unlocked",
      submissionId: null,
      recipient: EMAIL,
      subject: "Unlocked",
      html: "<p>Unlocked</p>",
      text: "Unlocked",
    },
    {
      key: `submission:${submission.id}:approved`,
      kind: "approved",
      submissionId: submission.id,
      recipient: EMAIL,
      subject: "Approved",
      html: "<p>Approved</p>",
      text: "Approved",
    },
    {
      key: "unrelated:delivery",
      kind: "approved",
      submissionId: null,
      recipient: "someone-else@example.test",
      subject: "Other",
      html: "<p>Other</p>",
      text: "Other",
    },
  ]);

  return { user, repo, issue, claim, event, submission, frame, badge };
}

describe("account export", () => {
  it("returns the owner's stored data without session tokens", async () => {
    const seeded = await seedFullAccount();
    const result = await exportAccount(handle.db, {
      userId: seeded.user.id,
      now: NOW,
    });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    const data = result.data;

    expect(data.formatVersion).toBe(1);
    expect(data.exportedAt).toBe(NOW.toISOString());
    expect(data.user).toMatchObject({
      id: seeded.user.id,
      githubId: "555001",
      login: "export-owner",
      name: "Export Owner",
      email: EMAIL,
      role: "reviewer",
      profilePublic: true,
      emailNotifications: true,
    });
    expect(data.linkedAccounts).toEqual([
      expect.objectContaining({ provider: "github", providerAccountId: "555001" }),
    ]);
    expect(data.totals).toEqual({ allTimePoints: "120", eventCount: "1" });
    expect(data.claims).toHaveLength(1);
    expect(data.claims[0]).toMatchObject({
      id: seeded.claim.id,
      ratingAtClaim: 1200,
      pointsAtClaim: 120,
      issueNumber: 42,
      issueUrl: expect.stringContaining(`/issues/42`),
    });
    expect(data.pointEvents).toHaveLength(1);
    expect(data.pointEvents[0]).toMatchObject({
      id: seeded.event.id,
      points: 120,
      reason: "merged_pr",
      meta: expect.objectContaining({ prNumber: 1 }),
    });
    expect(data.submissions).toHaveLength(1);
    expect(data.submissions[0]).toMatchObject({
      id: seeded.submission.id,
      pitch: "A useful project for contributors.",
      status: "pending",
    });
    expect(data.notifications).toHaveLength(1);
    expect(data.notifications[0]).toMatchObject({ title: "+120 points", href: "/points" });
    expect(data.decorations.owned.map((decoration) => decoration.key).sort()).toEqual(
      [seeded.frame.key, seeded.badge.key].sort(),
    );
    expect(data.decorations.equippedFrameKey).toBe(seeded.frame.key);
    expect(data.decorations.equippedBadgeKeys).toEqual([seeded.badge.key]);

    const serialized = JSON.stringify(data);
    expect(serialized).not.toContain("secret-session-token-value");
    expect(serialized).not.toContain("sessionToken");
  });

  it("returns typed not_found/deleted results and validates the user id", async () => {
    const missing = await exportAccount(handle.db, {
      userId: "00000000-0000-4000-8000-000000000000",
    });
    expect(missing).toEqual({ kind: "not_found" });

    const seeded = await seedFullAccount();
    await deleteAccount(handle.db, { userId: seeded.user.id, now: NOW });
    expect(await exportAccount(handle.db, { userId: seeded.user.id })).toEqual({
      kind: "deleted",
    });
    await expect(exportAccount(handle.db, { userId: "not-a-uuid" })).rejects.toBeInstanceOf(
      QueryInputError,
    );
  });
});

describe("account deletion", () => {
  it("anonymizes the user into a tombstone while preserving ledger history", async () => {
    const seeded = await seedFullAccount();
    const deletedAt = new Date(NOW.getTime() + 5_000);

    const result = await deleteAccount(handle.db, {
      userId: seeded.user.id,
      now: deletedAt,
    });
    expect(result).toEqual({ kind: "deleted", deletedAt });

    const [tombstone] = await handle.db.select().from(users).where(eq(users.id, seeded.user.id));
    expect(tombstone).toBeDefined();
    if (tombstone === undefined) throw new Error("Tombstone user missing");
    expect(tombstone).toMatchObject({
      id: seeded.user.id,
      githubId: deriveDeletedGitHubId(seeded.user.id),
      login: `deleted-${seeded.user.id}`,
      name: null,
      email: null,
      emailVerified: null,
      avatarUrl: null,
      image: null,
      role: "user",
      bannedAt: deletedAt,
      deletedAt,
      profilePublic: false,
      emailNotifications: false,
      abuseFlaggedAt: null,
      abuseFlagReason: null,
      claimsCheckedAt: null,
    });
    expect(tombstone.githubId < 0n).toBe(true);
    expect(tombstone.createdAt.getTime()).toBe(seeded.user.createdAt.getTime());

    expect(
      (await handle.db.select().from(accounts).where(eq(accounts.userId, seeded.user.id))).length,
    ).toBe(0);
    expect(
      (await handle.db.select().from(sessions).where(eq(sessions.userId, seeded.user.id))).length,
    ).toBe(0);
    expect(
      (
        await handle.db
          .select()
          .from(userNotifications)
          .where(eq(userNotifications.userId, seeded.user.id))
      ).length,
    ).toBe(0);
    expect(
      (
        await handle.db
          .select()
          .from(userDecorations)
          .where(eq(userDecorations.userId, seeded.user.id))
      ).length,
    ).toBe(0);
    expect(
      (
        await handle.db
          .select()
          .from(userEquippedFrames)
          .where(eq(userEquippedFrames.userId, seeded.user.id))
      ).length,
    ).toBe(0);
    expect(
      (
        await handle.db
          .select()
          .from(userEquippedBadges)
          .where(eq(userEquippedBadges.userId, seeded.user.id))
      ).length,
    ).toBe(0);

    const remainingEmails = await handle.db
      .select({ key: emailDeliveries.key })
      .from(emailDeliveries);
    expect(remainingEmails).toEqual([{ key: "unrelated:delivery" }]);

    const keptClaims = await handle.db
      .select({ id: claims.id })
      .from(claims)
      .where(eq(claims.userId, seeded.user.id));
    expect(keptClaims).toEqual([{ id: seeded.claim.id }]);
    const keptEvents = await handle.db
      .select({ id: pointEvents.id, points: pointEvents.points })
      .from(pointEvents)
      .where(eq(pointEvents.userId, seeded.user.id));
    expect(keptEvents).toEqual([{ id: seeded.event.id, points: 120 }]);
    const keptSubmission = await handle.db
      .select({ id: submissions.id })
      .from(submissions)
      .where(eq(submissions.submittedBy, seeded.user.id));
    expect(keptSubmission).toEqual([{ id: seeded.submission.id }]);

    const audits = await handle.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "user.deleted"), eq(auditLog.actorId, seeded.user.id)));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: seeded.user.id,
      target: seeded.user.id,
      meta: {},
    });

    const authUser = await getAuthUserById(handle.db, { userId: seeded.user.id });
    expect(authUser?.bannedAt).toEqual(deletedAt);
    expect(authUser?.githubId).toBe(deriveDeletedGitHubId(seeded.user.id).toString());

    // Tombstones cannot claim newly listed issues.
    const freshRepo = await createRepo(handle);
    const freshIssue = await createIssue(handle, freshRepo.id);
    const claimAttempt = await startClaim(handle.db, {
      userId: seeded.user.id,
      issueId: freshIssue.id,
      aiRatingEnabled: false,
      now: NOW,
    });
    expect(claimAttempt).toEqual({ kind: "banned" });
  });

  it("is idempotent, returns not_found for missing users and uses unique tombstones", async () => {
    const missing = await deleteAccount(handle.db, {
      userId: "00000000-0000-4000-8000-000000000000",
      now: NOW,
    });
    expect(missing).toEqual({ kind: "not_found" });

    const first = await createUser(handle, { githubId: 555101n, login: "delete-one" });
    const second = await createUser(handle, { githubId: 555102n, login: "delete-two" });
    const firstDeleted = await deleteAccount(handle.db, { userId: first.id, now: NOW });
    expect(firstDeleted.kind).toBe("deleted");

    const again = await deleteAccount(handle.db, {
      userId: first.id,
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(again).toEqual({ kind: "already_deleted", deletedAt: NOW });

    const audits = await handle.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(eq(auditLog.action, "user.deleted"));
    expect(audits).toHaveLength(1);

    const secondDeleted = await deleteAccount(handle.db, {
      userId: second.id,
      now: new Date(NOW.getTime() + 1_000),
    });
    expect(secondDeleted.kind).toBe("deleted");

    const tombstoneIds = await handle.db.execute<{ github_id: string }>(sql`
      SELECT github_id::text AS github_id FROM users WHERE deleted_at IS NOT NULL ORDER BY id
    `);
    expect(tombstoneIds.rows).toHaveLength(2);
    expect(new Set(tombstoneIds.rows.map((row) => row.github_id)).size).toBe(2);
    for (const row of tombstoneIds.rows) {
      expect(BigInt(row.github_id) < 0n).toBe(true);
    }
  });

  it("derives a deterministic negative bigint GitHub ID within range", () => {
    const userId = "11111111-2222-4333-8444-555555555555";
    const id = deriveDeletedGitHubId(userId);
    expect(id).toBe(deriveDeletedGitHubId(userId));
    expect(id).not.toBe(deriveDeletedGitHubId("11111111-2222-4333-8444-555555555556"));
    expect(id < 0n).toBe(true);
    expect(id >= -(2n ** 63n)).toBe(true);
  });
});
