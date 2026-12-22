import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import {
  getAdminUserDetail,
  getReviewQueueCounts,
  InvalidCursorError,
  listAdminUsers,
  QueryInputError,
  revokeUserSessions,
} from "./queries";
import { accounts, auditLog, sessions } from "./schema";
import { openTestDatabase, resetTestData } from "./test-support/database";
import { createRepo, createUser } from "./test-support/fixtures";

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

const NOW = new Date("2026-12-22T12:00:00.000Z");
const FUTURE = new Date("2027-01-05T12:00:00.000Z");
const PAST = new Date("2026-01-01T12:00:00.000Z");

async function addSession(
  userId: string,
  token: string,
  expires: Date,
  createdAt: Date = NOW,
): Promise<void> {
  await handle.db.insert(sessions).values({
    sessionToken: token,
    userId,
    expires,
    createdAt,
    updatedAt: createdAt,
  });
}

async function addAccount(
  userId: string,
  providerAccountId: string,
  overrides: Partial<typeof accounts.$inferInsert> = {},
): Promise<void> {
  await handle.db.insert(accounts).values({
    provider: "github",
    providerAccountId,
    userId,
    type: "oauth",
    scope: "read:user",
    ...overrides,
  });
}

describe("listAdminUsers and getAdminUserDetail", () => {
  it("pages accounts newest first with active session counts and login search", async () => {
    const older = await createUser(handle, {
      login: "octo-old",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    const newer = await createUser(handle, {
      login: "Octo-New",
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
    });
    const middle = await createUser(handle, {
      login: "someone-else",
      createdAt: new Date("2026-02-01T00:00:00.000Z"),
    });
    await addSession(older.id, "token-old-active", FUTURE);
    await addSession(newer.id, "token-new-active", FUTURE);
    await addSession(newer.id, "token-new-expired", PAST);

    const first = await listAdminUsers(handle.db, { limit: 2 });
    expect(first.items.map((item) => item.id)).toEqual([newer.id, middle.id]);
    expect(first.nextCursor).not.toBeNull();
    const newerRow = first.items[0];
    expect(newerRow?.activeSessionCount).toBe(1);
    expect(newerRow?.latestSessionExpiresAt?.toISOString()).toBe(FUTURE.toISOString());
    expect(Object.keys(newerRow ?? {})).not.toContain("sessionToken");

    const second = await listAdminUsers(handle.db, {
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });
    expect(second.items.map((item) => item.id)).toEqual([older.id]);
    expect(second.nextCursor).toBeNull();
    expect(second.items[0]?.activeSessionCount).toBe(1);

    const searched = await listAdminUsers(handle.db, { q: "octo" });
    expect(searched.items.map((item) => item.id)).toEqual([newer.id, older.id]);

    await expect(listAdminUsers(handle.db, { cursor: "not-a-cursor" })).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
    await expect(listAdminUsers(handle.db, { limit: 0 })).rejects.toBeInstanceOf(QueryInputError);
  });

  it("returns safe provider and session metadata without tokens or email", async () => {
    const user = await createUser(handle, { login: "detail-user", email: "secret@example.test" });
    await addAccount(user.id, "583231");
    await addSession(user.id, "token-active", FUTURE, new Date("2026-12-20T12:00:00.000Z"));
    await addSession(user.id, "token-expired", PAST, new Date("2026-01-01T12:00:00.000Z"));

    const detail = await getAdminUserDetail(handle.db, { userId: user.id });

    expect(detail).not.toBeNull();
    expect(detail?.login).toBe("detail-user");
    expect(detail?.activeSessionCount).toBe(1);
    expect(detail?.totalSessionCount).toBe(2);
    expect(detail?.accounts).toEqual([
      expect.objectContaining({
        provider: "github",
        providerAccountId: "583231",
        scope: "read:user",
      }),
    ]);
    expect(detail?.sessions).toHaveLength(2);
    expect(detail?.sessions[0]?.expires.toISOString()).toBe(FUTURE.toISOString());
    expect(Object.keys(detail?.sessions[0] ?? {})).not.toContain("sessionToken");
    expect(JSON.stringify(detail)).not.toContain("token-active");
    expect(JSON.stringify(detail)).not.toContain("secret@example.test");

    await expect(
      getAdminUserDetail(handle.db, { userId: "99999999-9999-4999-8999-999999999999" }),
    ).resolves.toBeNull();
    await expect(getAdminUserDetail(handle.db, { userId: "not-a-uuid" })).rejects.toBeInstanceOf(
      QueryInputError,
    );
  });
});

describe("revokeUserSessions", () => {
  async function actorAndTarget() {
    const actor = await createUser(handle, { role: "admin", login: "admin-user" });
    const target = await createUser(handle, { login: "target-user" });
    const bystander = await createUser(handle, { login: "bystander" });
    await addSession(target.id, "target-token-1", FUTURE);
    await addSession(target.id, "target-token-2", FUTURE);
    await addSession(bystander.id, "bystander-token", FUTURE);
    return { actor, target, bystander };
  }

  it("deletes only the target's sessions, audits once and repeats idempotently", async () => {
    const { actor, target, bystander } = await actorAndTarget();

    const first = await revokeUserSessions(handle.db, {
      actorId: actor.id,
      targetUserId: target.id,
      reason: "  lost laptop  ",
      now: NOW,
    });
    expect(first).toMatchObject({ kind: "revoked", revokedCount: 2 });
    expect(await handle.db.select().from(sessions).where(eq(sessions.userId, target.id))).toEqual(
      [],
    );
    expect(
      await handle.db.select().from(sessions).where(eq(sessions.userId, bystander.id)),
    ).toHaveLength(1);

    const audits = await handle.db.select().from(auditLog).where(eq(auditLog.target, target.id));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: actor.id,
      action: "user.sessions_revoked",
      target: target.id,
    });
    expect(audits[0]?.meta).toMatchObject({
      actorLogin: "admin-user",
      targetLogin: "target-user",
      revokedCount: 2,
      reason: "lost laptop",
    });
    expect(JSON.stringify(audits[0]?.meta)).not.toContain("target-token");

    const second = await revokeUserSessions(handle.db, {
      actorId: actor.id,
      targetUserId: target.id,
      now: NOW,
    });
    expect(second).toMatchObject({ kind: "already", revokedCount: 0 });
    expect(
      await handle.db.select().from(auditLog).where(eq(auditLog.target, target.id)),
    ).toHaveLength(1);
  });

  it("rejects self-revocation, non-admin actors and missing rows", async () => {
    const { actor, target } = await actorAndTarget();

    await expect(
      revokeUserSessions(handle.db, {
        actorId: target.id,
        targetUserId: target.id,
        now: NOW,
      }),
    ).resolves.toEqual({ kind: "cannot_revoke_self" });
    expect(
      await handle.db.select().from(sessions).where(eq(sessions.userId, target.id)),
    ).toHaveLength(2);

    const plainUser = await createUser(handle, { role: "user", login: "plain-user" });
    await expect(
      revokeUserSessions(handle.db, {
        actorId: plainUser.id,
        targetUserId: target.id,
        now: NOW,
      }),
    ).resolves.toEqual({ kind: "actor_forbidden" });

    const bannedAdmin = await createUser(handle, {
      role: "admin",
      login: "banned-admin",
      bannedAt: NOW,
    });
    await expect(
      revokeUserSessions(handle.db, {
        actorId: bannedAdmin.id,
        targetUserId: target.id,
        now: NOW,
      }),
    ).resolves.toEqual({ kind: "actor_forbidden" });

    await expect(
      revokeUserSessions(handle.db, {
        actorId: "99999999-9999-4999-8999-999999999999",
        targetUserId: target.id,
        now: NOW,
      }),
    ).resolves.toEqual({ kind: "actor_not_found" });

    await expect(
      revokeUserSessions(handle.db, {
        actorId: actor.id,
        targetUserId: "99999999-9999-4999-8999-999999999999",
        now: NOW,
      }),
    ).resolves.toEqual({ kind: "target_not_found" });
  });
});

describe("getReviewQueueCounts", () => {
  it("counts review states while excluding removed repositories", async () => {
    const pending = {
      status: "hidden",
      reviewState: "pending",
      approvedAt: null,
      approvedBy: null,
      listedAt: null,
    } as const;
    const dismissed = {
      status: "hidden",
      reviewState: "dismissed",
      approvedAt: null,
      approvedBy: null,
      listedAt: null,
      reviewReason: "Not a fit for the catalog",
    } as const;

    await createRepo(handle, pending);
    await createRepo(handle, pending);
    await createRepo(handle, { status: "listed", reviewState: "approved" });
    await createRepo(handle, dismissed);
    await createRepo(handle, { ...pending, status: "removed" });
    await createRepo(handle, { status: "removed", reviewState: "approved" });

    await expect(getReviewQueueCounts(handle.db)).resolves.toEqual({
      pending: 2,
      approved: 1,
      dismissed: 1,
    });
  });
});
