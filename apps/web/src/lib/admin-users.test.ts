import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  revokeUserSessions: vi.fn(),
}));

vi.mock("@osquest/db", () => ({ revokeUserSessions: mocks.revokeUserSessions }));

import { type AdminUserAction, executeAdminUserAction, parseAdminUserAction } from "./admin-users";

const ACTOR_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_ID = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-22T12:00:00.000Z");
const USER = {
  id: TARGET_ID,
  githubId: "583231",
  login: "hubot",
  role: "user" as const,
  bannedAt: null,
  abuseFlaggedAt: null,
  abuseFlagReason: null,
};

beforeEach(() => {
  mocks.revokeUserSessions.mockReset();
});

describe("parseAdminUserAction", () => {
  it("accepts the revoke_sessions action and trims an optional reason", () => {
    expect(parseAdminUserAction({ action: "revoke_sessions", userId: TARGET_ID })).toEqual({
      ok: true,
      action: { action: "revoke_sessions", userId: TARGET_ID },
    });
    expect(
      parseAdminUserAction({
        action: "revoke_sessions",
        userId: TARGET_ID,
        reason: "  lost laptop  ",
      }),
    ).toEqual({
      ok: true,
      action: { action: "revoke_sessions", userId: TARGET_ID, reason: "lost laptop" },
    });
  });

  it("rejects other actions, malformed ids, unknown keys and oversized reasons", () => {
    expect(parseAdminUserAction({ action: "ban", userId: TARGET_ID })).toMatchObject({
      ok: false,
      fields: ["action"],
    });
    expect(parseAdminUserAction({ action: "revoke_sessions", userId: "nope" })).toMatchObject({
      ok: false,
      fields: ["userId"],
    });
    expect(
      parseAdminUserAction({ action: "revoke_sessions", userId: TARGET_ID, extra: true }),
    ).toMatchObject({ ok: false, fields: ["(root)"] });
    expect(
      parseAdminUserAction({
        action: "revoke_sessions",
        userId: TARGET_ID,
        reason: "x".repeat(501),
      }),
    ).toMatchObject({ ok: false, fields: ["reason"] });
  });
});

describe("executeAdminUserAction", () => {
  const action: AdminUserAction = {
    action: "revoke_sessions",
    userId: TARGET_ID,
    reason: "lost laptop",
  };

  it("maps revoked and already outcomes to no-store 200 bodies", async () => {
    mocks.revokeUserSessions.mockResolvedValueOnce({
      kind: "revoked",
      revokedCount: 2,
      user: USER,
    });
    expect(
      await executeAdminUserAction({ db: {} as never, action, actorId: ACTOR_ID, now: NOW }),
    ).toEqual({
      status: 200,
      body: { ok: true, kind: "revoked", revokedCount: 2, user: USER },
    });
    expect(mocks.revokeUserSessions).toHaveBeenCalledWith(
      {},
      {
        actorId: ACTOR_ID,
        targetUserId: TARGET_ID,
        reason: "lost laptop",
        now: NOW,
      },
    );

    mocks.revokeUserSessions.mockResolvedValueOnce({
      kind: "already",
      revokedCount: 0,
      user: USER,
    });
    expect(
      await executeAdminUserAction({ db: {} as never, action, actorId: ACTOR_ID, now: NOW }),
    ).toEqual({
      status: 200,
      body: { ok: true, kind: "already", revokedCount: 0, user: USER },
    });
  });

  it("maps DB failure outcomes to typed HTTP errors", async () => {
    const cases = [
      ["actor_not_found", 401, "unauthenticated"],
      ["actor_forbidden", 403, "forbidden"],
      ["target_not_found", 404, "target_not_found"],
      ["cannot_revoke_self", 400, "cannot_revoke_self"],
    ] as const;
    for (const [kind, status, error] of cases) {
      mocks.revokeUserSessions.mockResolvedValueOnce({ kind });
      const outcome = await executeAdminUserAction({
        db: {} as never,
        action,
        actorId: ACTOR_ID,
        now: NOW,
      });
      expect(outcome.status).toBe(status);
      expect(outcome.body).toMatchObject({ ok: false, error });
    }
  });
});
