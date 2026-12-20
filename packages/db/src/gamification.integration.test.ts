import { DECORATION_CATALOG } from "@osquest/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import {
  awardDecorations,
  ensureDecorationCatalog,
  getDecorationInputs,
  getProfileSettings,
  getPublicProfile,
  InvalidCursorError,
  listDecorationUsers,
  listUnreadNotifications,
  listUserPointHistory,
  markAllNotificationsRead,
  markNotificationRead,
  QueryInputError,
  updateProfileSettings,
} from "./queries";
import {
  claims,
  decorations,
  emailDeliveries,
  pointEvents,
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
const SITE_URL = "https://osquest.example/";

async function addLedgerEvent(
  userId: string,
  input: {
    prNodeId: string;
    points: number;
    reason?: "merged_pr" | "revert" | "bonus" | "adjustment";
    createdAt?: Date;
    meta?: Record<string, unknown>;
    claimId?: string | null;
  },
): Promise<string> {
  const [row] = await handle.db
    .insert(pointEvents)
    .values({
      userId,
      claimId: input.claimId ?? null,
      prNodeId: input.prNodeId,
      prUrl: `https://github.com/acme/widget/pull/${input.prNodeId}`,
      points: input.points,
      reason: input.reason ?? "merged_pr",
      meta: input.meta ?? {},
      createdAt: input.createdAt ?? NOW,
    })
    .returning({ id: pointEvents.id });
  if (row === undefined) throw new Error("point event insert failed");
  return row.id;
}

describe("decoration catalog and worker inputs", () => {
  it("upserts the pure catalog idempotently", async () => {
    expect(await ensureDecorationCatalog(handle.db)).toBe(DECORATION_CATALOG.length);
    expect(await ensureDecorationCatalog(handle.db)).toBe(DECORATION_CATALOG.length);
    const rows = await handle.db
      .select({ key: decorations.key, kind: decorations.kind, assetRef: decorations.assetRef })
      .from(decorations);
    expect(rows).toHaveLength(DECORATION_CATALOG.length);
    expect(new Set(rows.map((row) => row.key))).toEqual(
      new Set(DECORATION_CATALOG.map((entry) => entry.key)),
    );
    for (const row of rows) {
      expect(row.assetRef.endsWith(".svg")).toBe(true);
    }
  });

  it("lists non-banned users with ledger rows using keyset pagination", async () => {
    await ensureDecorationCatalog(handle.db);
    const withPoints = [];
    for (let index = 0; index < 4; index += 1) {
      const user = await createUser(handle, { login: `worker-user-${index}` });
      await addLedgerEvent(user.id, { prNodeId: `PR_w${index}`, points: 10 });
      withPoints.push(user);
    }
    const banned = await createUser(handle, {
      login: "worker-banned",
      bannedAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    await addLedgerEvent(banned.id, { prNodeId: "PR_banned", points: 10 });
    await createUser(handle, { login: "worker-no-events" });

    const expected = withPoints.map((user) => user.id).sort();
    const seen: string[] = [];
    let afterUserId: string | undefined;
    do {
      const page = await listDecorationUsers(handle.db, {
        limit: 2,
        ...(afterUserId === undefined ? {} : { afterUserId }),
      });
      seen.push(...page.userIds);
      afterUserId = page.nextAfterUserId ?? undefined;
    } while (afterUserId !== undefined);
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(4);
  });

  it("gathers ledger totals and merges from meta with legacy claim/repo fallbacks", async () => {
    const user = await createUser(handle, { login: "inputs-user" });
    const repo = await createRepo(handle, {
      owner: "LegacyOrg",
      name: "LegacyRepo",
      fullName: "LegacyOrg/LegacyRepo",
      primaryLanguage: "Rust",
      stars: 250,
      listedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    const issue = await createIssue(handle, repo.id);
    const [legacyClaim] = await handle.db
      .insert(claims)
      .values({
        userId: user.id,
        issueId: issue.id,
        ratingAtClaim: 900,
        pointsAtClaim: 90,
        claimedAt: new Date("2026-02-01T00:00:00.000Z"),
        status: "merged",
        resolvedPrNodeId: "PR_legacy",
      })
      .returning({ id: claims.id });
    if (legacyClaim === undefined) throw new Error("claim insert failed");

    await addLedgerEvent(user.id, {
      prNodeId: "PR_meta",
      points: 150,
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
      meta: {
        repoFullName: "Acme/Widget",
        repoLanguage: "TypeScript",
        repoStars: 80,
        repoListedAt: "2026-01-20T00:00:00.000Z",
        ratingAtClaim: 1800,
        prNumber: 4,
      },
    });
    await addLedgerEvent(user.id, {
      prNodeId: "PR_legacy",
      claimId: legacyClaim.id,
      points: 90,
      createdAt: new Date("2026-02-01T00:00:00.000Z"),
      meta: {},
    });
    await addLedgerEvent(user.id, {
      prNodeId: "PR_meta",
      points: -150,
      reason: "revert",
      createdAt: new Date("2026-03-05T00:00:00.000Z"),
    });
    await addLedgerEvent(user.id, {
      prNodeId: "PR_bonus",
      points: 15,
      reason: "bonus",
      createdAt: new Date("2026-03-06T00:00:00.000Z"),
    });

    const inputs = await getDecorationInputs(handle.db, { userId: user.id });
    expect(inputs.totalPoints).toBe(150 + 90 - 150 + 15);
    expect(inputs.merges).toHaveLength(2);
    expect(inputs.merges[0]).toMatchObject({
      points: 90,
      createdAtMs: new Date("2026-02-01T00:00:00.000Z").getTime(),
      repoKey: "legacyorg/legacyrepo",
      language: "Rust",
      repoStars: 250,
      repoListedAtMs: new Date("2026-01-01T00:00:00.000Z").getTime(),
      ratingAtClaim: 900,
    });
    expect(inputs.merges[1]).toMatchObject({
      points: 150,
      createdAtMs: new Date("2026-03-01T00:00:00.000Z").getTime(),
      repoKey: "acme/widget",
      language: "TypeScript",
      repoStars: 80,
      repoListedAtMs: new Date("2026-01-20T00:00:00.000Z").getTime(),
      ratingAtClaim: 1800,
    });
    await expect(getDecorationInputs(handle.db, { userId: "not-a-uuid" })).rejects.toBeInstanceOf(
      QueryInputError,
    );
  });
});

describe("awardDecorations", () => {
  it("unlocks once, creates notification and optional email once, and keeps unknown keys visible", async () => {
    await ensureDecorationCatalog(handle.db);
    const user = await createUser(handle, {
      login: "deco-alice",
      email: "alice@example.com",
    });

    const first = await awardDecorations(handle.db, {
      userId: user.id,
      keys: ["frame_kindled", "first_merge", "not_real"],
      now: NOW,
      siteUrl: SITE_URL,
    });
    expect(first).toEqual({
      kind: "ok",
      userId: user.id,
      newlyAwarded: ["first_merge", "frame_kindled"],
      notificationsCreated: 2,
      emailsQueued: 2,
      unknownKeys: ["not_real"],
    });

    const owned = await handle.db
      .select({ decorationId: userDecorations.decorationId })
      .from(userDecorations)
      .where(eq(userDecorations.userId, user.id));
    expect(owned).toHaveLength(2);

    const notifications = await handle.db
      .select({
        kind: userNotifications.kind,
        dedupeKey: userNotifications.dedupeKey,
        href: userNotifications.href,
      })
      .from(userNotifications)
      .where(eq(userNotifications.userId, user.id));
    expect(notifications).toHaveLength(2);
    expect(notifications.map((row) => row.dedupeKey).sort()).toEqual([
      `decoration_unlocked:${user.id}:first_merge`,
      `decoration_unlocked:${user.id}:frame_kindled`,
    ]);
    expect(notifications.every((row) => row.kind === "decoration_unlocked")).toBe(true);
    expect(notifications.every((row) => row.href === "/u/deco-alice")).toBe(true);

    const emails = await handle.db
      .select({
        key: emailDeliveries.key,
        kind: emailDeliveries.kind,
        recipient: emailDeliveries.recipient,
        text: emailDeliveries.text,
      })
      .from(emailDeliveries);
    expect(emails).toHaveLength(2);
    expect(emails.map((row) => row.key).sort()).toEqual([
      `decoration_unlocked:${user.id}:first_merge`,
      `decoration_unlocked:${user.id}:frame_kindled`,
    ]);
    expect(emails.every((row) => row.kind === "decoration_unlocked")).toBe(true);
    expect(emails.every((row) => row.recipient === "alice@example.com")).toBe(true);
    expect(emails.some((row) => row.text.includes("https://osquest.example/u/deco-alice"))).toBe(
      true,
    );

    const second = await awardDecorations(handle.db, {
      userId: user.id,
      keys: ["first_merge", "frame_kindled"],
      now: new Date(NOW.getTime() + 60_000),
      siteUrl: SITE_URL,
    });
    expect(second).toEqual({
      kind: "ok",
      userId: user.id,
      newlyAwarded: [],
      notificationsCreated: 0,
      emailsQueued: 0,
      unknownKeys: [],
    });
    expect(
      (
        await handle.db
          .select({ id: userDecorations.decorationId })
          .from(userDecorations)
          .where(eq(userDecorations.userId, user.id))
      ).length,
    ).toBe(2);
    expect((await handle.db.select().from(emailDeliveries)).length).toBe(2);
    expect((await handle.db.select().from(userNotifications)).length).toBe(2);
  });

  it("respects the email mute toggle, missing email and missing users", async () => {
    await ensureDecorationCatalog(handle.db);
    const muted = await createUser(handle, {
      login: "muted-user",
      email: "muted@example.com",
      emailNotifications: false,
    });
    const mutedResult = await awardDecorations(handle.db, {
      userId: muted.id,
      keys: ["first_merge"],
      now: NOW,
      siteUrl: SITE_URL,
    });
    expect(mutedResult).toMatchObject({
      kind: "ok",
      newlyAwarded: ["first_merge"],
      notificationsCreated: 1,
      emailsQueued: 0,
    });
    expect((await handle.db.select().from(emailDeliveries)).length).toBe(0);

    const noEmail = await createUser(handle, { login: "no-email-user", email: null });
    const noEmailResult = await awardDecorations(handle.db, {
      userId: noEmail.id,
      keys: ["first_merge"],
      now: NOW,
      siteUrl: SITE_URL,
    });
    expect(noEmailResult).toMatchObject({ kind: "ok", emailsQueued: 0, notificationsCreated: 1 });

    expect(
      await awardDecorations(handle.db, {
        userId: crypto.randomUUID(),
        keys: ["first_merge"],
        now: NOW,
      }),
    ).toEqual({ kind: "user_not_found" });

    const empty = await awardDecorations(handle.db, {
      userId: noEmail.id,
      keys: [],
      now: NOW,
    });
    expect(empty).toMatchObject({ kind: "ok", newlyAwarded: [] });
  });
});

describe("public profile and profile settings", () => {
  async function seedProfileUser(): Promise<{ userId: string; login: string }> {
    await ensureDecorationCatalog(handle.db);
    const user = await createUser(handle, {
      login: "profile-alice",
      email: "profile@example.com",
      avatarUrl: "https://avatars.example.invalid/alice",
    });
    await awardDecorations(handle.db, {
      userId: user.id,
      keys: ["first_merge", "five_merges", "frame_kindled"],
      now: new Date("2026-12-01T00:00:00.000Z"),
    });
    await addLedgerEvent(user.id, {
      prNodeId: "PR_1",
      points: 120,
      createdAt: new Date("2026-12-01T10:00:00.000Z"),
      meta: { repoFullName: "acme/widget", prNumber: 4 },
    });
    await addLedgerEvent(user.id, {
      prNodeId: "PR_2",
      points: 80,
      createdAt: new Date("2026-12-08T10:00:00.000Z"),
      meta: { repoFullName: "acme/api", prNumber: 5 },
    });
    await addLedgerEvent(user.id, {
      prNodeId: "PR_2",
      points: -50,
      reason: "revert",
      createdAt: new Date("2026-12-10T10:00:00.000Z"),
      meta: {},
    });
    await addLedgerEvent(user.id, {
      prNodeId: "PR_bonus",
      points: 10,
      reason: "bonus",
      createdAt: new Date("2026-12-11T10:00:00.000Z"),
      meta: {},
    });
    return { userId: user.id, login: user.login };
  }

  it("returns ledger totals, streak, decorations, merged PRs and activity", async () => {
    const { userId, login } = await seedProfileUser();
    const other = await createUser(handle, { login: "viewer" });

    const result = await getPublicProfile(handle.db, { login, now: NOW });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.profile).toMatchObject({
      userId,
      login,
      avatarUrl: "https://avatars.example.invalid/alice",
      profilePublic: true,
      isOwner: false,
      totalPoints: "160",
      monthPoints: "160",
      mergedPrCount: "2",
      streak: { current: 2, best: 2 },
      equippedFrameKey: null,
      equippedBadgeKeys: [],
    });
    expect(result.profile.decorations.map((decoration) => decoration.key).sort()).toEqual([
      "first_merge",
      "five_merges",
      "frame_kindled",
    ]);
    for (const decoration of result.profile.decorations) {
      expect(decoration.awardedAt).not.toBeNull();
      expect(decoration.assetRef.endsWith(".svg")).toBe(true);
    }
    expect(
      result.profile.mergedPrs.map((pr) => [pr.repoFullName, pr.prNumber, pr.points, pr.prUrl]),
    ).toEqual([
      ["acme/api", 5, 80, "https://github.com/acme/widget/pull/PR_2"],
      ["acme/widget", 4, 120, "https://github.com/acme/widget/pull/PR_1"],
    ]);
    expect(result.profile.activity).toEqual([
      { day: "2026-12-01", count: 1 },
      { day: "2026-12-08", count: 1 },
    ]);

    const ownerView = await getPublicProfile(handle.db, {
      login,
      viewerUserId: userId,
      now: NOW,
    });
    expect(ownerView.kind === "ok" && ownerView.profile.isOwner).toBe(true);
    const otherView = await getPublicProfile(handle.db, {
      login,
      viewerUserId: other.id,
      now: NOW,
    });
    expect(otherView.kind === "ok" && otherView.profile.isOwner).toBe(false);
    expect(await getPublicProfile(handle.db, { login: "missing", now: NOW })).toEqual({
      kind: "not_found",
    });
  });

  it("equips an owned frame and badges, persists privacy/email toggles and rejects unowned keys", async () => {
    const { userId, login } = await seedProfileUser();
    await ensureDecorationCatalog(handle.db);

    const updated = await updateProfileSettings(handle.db, {
      userId,
      profilePublic: false,
      emailNotifications: false,
      frameKey: "frame_kindled",
      badgeKeys: ["five_merges", "first_merge"],
    });
    expect(updated.kind).toBe("ok");
    if (updated.kind === "ok") {
      expect(updated.settings).toMatchObject({
        profilePublic: false,
        emailNotifications: false,
        equippedFrameKey: "frame_kindled",
        equippedBadgeKeys: ["five_merges", "first_merge"],
      });
    }

    const frames = await handle.db
      .select()
      .from(userEquippedFrames)
      .where(eq(userEquippedFrames.userId, userId));
    expect(frames).toHaveLength(1);
    const badges = await handle.db
      .select({ slot: userEquippedBadges.slot })
      .from(userEquippedBadges)
      .where(eq(userEquippedBadges.userId, userId));
    expect(badges.map((row) => row.slot).sort()).toEqual([1, 2]);

    expect(await getPublicProfile(handle.db, { login, now: NOW })).toEqual({ kind: "private" });
    const ownerView = await getPublicProfile(handle.db, {
      login,
      viewerUserId: userId,
      now: NOW,
    });
    expect(ownerView.kind).toBe("ok");
    if (ownerView.kind === "ok") {
      expect(ownerView.profile).toMatchObject({
        profilePublic: false,
        isOwner: true,
        equippedFrameKey: "frame_kindled",
        equippedBadgeKeys: ["five_merges", "first_merge"],
      });
    }

    const notOwnedFrame = await updateProfileSettings(handle.db, {
      userId,
      frameKey: "frame_blazing",
    });
    expect(notOwnedFrame).toEqual({ kind: "not_owned", keys: ["frame_blazing"] });
    const wrongKind = await updateProfileSettings(handle.db, {
      userId,
      frameKey: "first_merge",
      badgeKeys: ["frame_kindled"],
    });
    expect(wrongKind).toEqual({ kind: "not_owned", keys: ["first_merge", "frame_kindled"] });
    // Failed validation must leave existing equipment untouched.
    const settingsAfterFailure = await getProfileSettings(handle.db, { userId });
    expect(settingsAfterFailure.kind === "ok" && settingsAfterFailure.settings).toMatchObject({
      equippedFrameKey: "frame_kindled",
      equippedBadgeKeys: ["five_merges", "first_merge"],
    });

    const unequipped = await updateProfileSettings(handle.db, {
      userId,
      frameKey: null,
      badgeKeys: [],
      profilePublic: true,
    });
    expect(unequipped.kind).toBe("ok");
    if (unequipped.kind === "ok") {
      expect(unequipped.settings).toMatchObject({
        profilePublic: true,
        equippedFrameKey: null,
        equippedBadgeKeys: [],
      });
    }
    expect(await handle.db.select().from(userEquippedFrames)).toEqual([]);
    expect(await handle.db.select().from(userEquippedBadges)).toEqual([]);

    await expect(
      updateProfileSettings(handle.db, {
        userId,
        badgeKeys: ["first_merge", "five_merges", "frame_kindled", "first_merge"],
      }),
    ).rejects.toBeInstanceOf(QueryInputError);
    await expect(
      updateProfileSettings(handle.db, {
        userId,
        badgeKeys: ["first_merge", "first_merge"],
      }),
    ).rejects.toBeInstanceOf(QueryInputError);
    expect(
      await updateProfileSettings(handle.db, { userId: crypto.randomUUID(), profilePublic: true }),
    ).toEqual({ kind: "not_found" });
    expect(await getProfileSettings(handle.db, { userId: crypto.randomUUID() })).toEqual({
      kind: "not_found",
    });
  });

  it("hides banned accounts and keeps settings owner-scoped", async () => {
    const banned = await createUser(handle, {
      login: "banned-profile",
      bannedAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    expect(await getPublicProfile(handle.db, { login: "banned-profile", now: NOW })).toEqual({
      kind: "not_found",
    });
    const settings = await getProfileSettings(handle.db, { userId: banned.id });
    expect(settings.kind).toBe("ok");
  });
});

describe("points history and notifications", () => {
  it("returns every ledger row with reason including negative reversals and paginates by keyset", async () => {
    const user = await createUser(handle, { login: "history-user" });
    const base = new Date("2026-12-01T00:00:00.000Z");
    const ids: string[] = [];
    ids.push(
      await addLedgerEvent(user.id, {
        prNodeId: "PR_h1",
        points: 120,
        createdAt: new Date(base.getTime() + 0),
        meta: { repoFullName: "acme/widget", prNumber: 1 },
      }),
    );
    ids.push(
      await addLedgerEvent(user.id, {
        prNodeId: "PR_h2",
        points: 80,
        createdAt: new Date(base.getTime() + 60_000),
        meta: { repoFullName: "acme/api", prNumber: 2 },
      }),
    );
    ids.push(
      await addLedgerEvent(user.id, {
        prNodeId: "PR_h2",
        points: -80,
        reason: "revert",
        createdAt: new Date(base.getTime() + 120_000),
        meta: {},
      }),
    );
    ids.push(
      await addLedgerEvent(user.id, {
        prNodeId: "PR_bonus",
        points: 15,
        reason: "bonus",
        createdAt: new Date(base.getTime() + 180_000),
        meta: {},
      }),
    );
    // Same timestamp as PR_h1; id breaks the tie deterministically.
    ids.push(
      await addLedgerEvent(user.id, {
        prNodeId: "PR_h3",
        points: 40,
        createdAt: new Date(base.getTime() + 0),
        meta: { repoFullName: "acme/widget", prNumber: 3 },
      }),
    );

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listUserPointHistory(handle.db, {
        userId: user.id,
        limit: 2,
        ...(cursor === null ? {} : { cursor }),
      });
      for (const item of page.items) {
        seen.push(item.eventId);
        expect(item.prUrl.startsWith("https://github.com/")).toBe(true);
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);

    const all = await listUserPointHistory(handle.db, { userId: user.id, limit: 10 });
    const ordered = all.items.map((item) => [item.points, item.reason]);
    expect(ordered.slice(0, 3)).toEqual([
      [15, "bonus"],
      [-80, "revert"],
      [80, "merged_pr"],
    ]);
    expect(
      ordered
        .slice(3)
        .map((entry) => Number(entry[0] ?? 0))
        .sort((a, b) => a - b),
    ).toEqual([40, 120]);
    const merged = all.items.filter((item) => item.reason === "merged_pr");
    expect(
      merged
        .map((item) => [item.prNumber ?? 0, item.repoFullName] as [number, string | null])
        .sort((a, b) => a[0] - b[0]),
    ).toEqual([
      [1, "acme/widget"],
      [2, "acme/api"],
      [3, "acme/widget"],
    ]);
    expect(all.items.reduce((sum, item) => sum + item.points, 0)).toBe(175);

    await expect(
      listUserPointHistory(handle.db, { userId: user.id, cursor: "broken" }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  it("lists unread notifications and marks one or all as read only for their owner", async () => {
    await ensureDecorationCatalog(handle.db);
    const owner = await createUser(handle, { login: "notify-owner" });
    const other = await createUser(handle, { login: "notify-other" });
    await awardDecorations(handle.db, {
      userId: owner.id,
      keys: ["first_merge", "five_merges"],
      now: new Date("2026-12-01T10:00:00.000Z"),
    });
    await awardDecorations(handle.db, {
      userId: other.id,
      keys: ["first_merge"],
      now: new Date("2026-12-01T11:00:00.000Z"),
    });

    const unread = await listUnreadNotifications(handle.db, { userId: owner.id });
    expect(unread).toHaveLength(2);
    expect(unread.map((row) => row.createdAt)).toEqual(
      [...unread.map((row) => row.createdAt)].sort().reverse(),
    );
    const [first] = unread;
    if (first === undefined) throw new Error("expected unread notification");

    expect(
      await markNotificationRead(handle.db, {
        userId: other.id,
        notificationId: first.id,
        now: NOW,
      }),
    ).toEqual({ kind: "not_found" });
    expect((await listUnreadNotifications(handle.db, { userId: owner.id })).length).toBe(2);

    expect(
      await markNotificationRead(handle.db, {
        userId: owner.id,
        notificationId: first.id,
        now: NOW,
      }),
    ).toEqual({ kind: "ok" });
    expect(
      await markNotificationRead(handle.db, {
        userId: owner.id,
        notificationId: first.id,
        now: new Date(NOW.getTime() + 60_000),
      }),
    ).toEqual({ kind: "ok" });
    expect((await listUnreadNotifications(handle.db, { userId: owner.id })).length).toBe(1);

    expect(await markAllNotificationsRead(handle.db, { userId: owner.id, now: NOW })).toBe(1);
    expect(await markAllNotificationsRead(handle.db, { userId: owner.id, now: NOW })).toBe(0);
    expect(await listUnreadNotifications(handle.db, { userId: owner.id })).toEqual([]);
    expect((await listUnreadNotifications(handle.db, { userId: other.id })).length).toBe(1);

    const storedOwner = await handle.db
      .select({ readAt: userNotifications.readAt })
      .from(userNotifications)
      .where(eq(userNotifications.id, first.id));
    expect(storedOwner[0]?.readAt?.toISOString()).toBe(NOW.toISOString());
  });
});

describe("notification schema constraints", () => {
  it("prevents duplicate notification dedupe keys", async () => {
    const user = await createUser(handle, { login: "dedupe-user" });
    await handle.db.insert(userNotifications).values({
      userId: user.id,
      kind: "points_awarded",
      dedupeKey: "dedupe-key",
      title: "Title",
      body: "Body",
    });
    await expect(
      handle.db.insert(userNotifications).values({
        userId: user.id,
        kind: "points_awarded",
        dedupeKey: "dedupe-key",
        title: "Title",
        body: "Body",
      }),
    ).rejects.toThrow();
  });

  it("checks profile settings booleans default to true", async () => {
    const user = await createUser(handle);
    expect(user.profilePublic).toBe(true);
    expect(user.emailNotifications).toBe(true);
    const [fromDb] = await handle.db
      .select({
        profilePublic: users.profilePublic,
        emailNotifications: users.emailNotifications,
      })
      .from(users)
      .where(eq(users.id, user.id));
    expect(fromDb).toEqual({ profilePublic: true, emailNotifications: true });
  });
});
