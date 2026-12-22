import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadWebEnv: vi.fn(() => ({ SITE_URL: "https://osquest.test" })),
  getAdminActor: vi.fn(),
  getDb: vi.fn(() => ({ db: {} })),
  revokeUserSessions: vi.fn(),
  checkAdminMutationRateLimit: vi.fn(),
  clientIpFromHeaders: vi.fn(() => "203.0.113.5"),
  logRouteFailure: vi.fn(),
  QueryInputError: class QueryInputError extends Error {},
}));

vi.mock("@osquest/config", () => ({ loadWebEnv: mocks.loadWebEnv }));
vi.mock("@/lib/admin-auth", () => ({ getAdminActor: mocks.getAdminActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/rate-limit", () => ({
  checkAdminMutationRateLimit: mocks.checkAdminMutationRateLimit,
  clientIpFromHeaders: mocks.clientIpFromHeaders,
}));
vi.mock("@/lib/logger", () => ({ logRouteFailure: mocks.logRouteFailure }));
vi.mock("@osquest/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@osquest/db")>();
  return {
    ...actual,
    QueryInputError: mocks.QueryInputError,
    revokeUserSessions: mocks.revokeUserSessions,
  };
});

import { POST } from "./route";

const ADMIN_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_ID = "33333333-3333-4333-8333-333333333333";
const ACTOR = {
  kind: "admin" as const,
  actor: { id: ADMIN_ID, githubId: "700001", login: "octocat" },
};
const USER = {
  id: TARGET_ID,
  githubId: "583231",
  login: "hubot",
  role: "user" as const,
  bannedAt: null,
  abuseFlaggedAt: null,
  abuseFlagReason: null,
};

function postRequest(
  body: unknown = { action: "revoke_sessions", userId: TARGET_ID },
  headers: Record<string, string> = {},
  method = "POST",
): Request {
  const init: RequestInit = {
    method,
    headers: {
      origin: "https://osquest.test",
      host: "osquest.test",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.5",
      ...headers,
    },
  };
  if (method !== "GET") {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new Request("https://osquest.test/api/admin/users", init);
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  mocks.loadWebEnv.mockReturnValue({ SITE_URL: "https://osquest.test" });
  mocks.getDb.mockReturnValue({ db: {} });
  mocks.clientIpFromHeaders.mockReturnValue("203.0.113.5");
  mocks.getAdminActor.mockResolvedValue(ACTOR);
  mocks.checkAdminMutationRateLimit.mockResolvedValue({ allowed: true });
  mocks.revokeUserSessions.mockResolvedValue({ kind: "revoked", revokedCount: 2, user: USER });
});

describe("POST /api/admin/users", () => {
  it("rejects cross-origin, cross-site, non-JSON and non-POST before auth or rate limiting", async () => {
    const crossOrigin = await POST(postRequest({}, { origin: "https://evil.test" }));
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toEqual({ ok: false, error: "invalid_origin" });

    const crossSite = await POST(postRequest({}, { "sec-fetch-site": "cross-site" }));
    expect(crossSite.status).toBe(403);
    expect(await crossSite.json()).toEqual({ ok: false, error: "cross_site_request" });

    const plain = await POST(postRequest({}, { "content-type": "text/plain" }));
    expect(plain.status).toBe(415);
    expect(await plain.json()).toEqual({ ok: false, error: "invalid_content_type" });

    const wrongMethod = await POST(postRequest({}, {}, "GET"));
    expect(wrongMethod.status).toBe(405);
    expect(await wrongMethod.json()).toEqual({ ok: false, error: "method_not_allowed" });

    expect(mocks.getAdminActor).not.toHaveBeenCalled();
    expect(mocks.checkAdminMutationRateLimit).not.toHaveBeenCalled();
    expect(mocks.revokeUserSessions).not.toHaveBeenCalled();
  });

  it("requires a fresh admin before rate limiting or parsing the body", async () => {
    mocks.getAdminActor.mockResolvedValueOnce({ kind: "unauthenticated" });
    const signedOut = await POST(postRequest());
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({
      ok: false,
      error: "unauthenticated",
      message: "Sign in with GitHub to continue.",
    });

    mocks.getAdminActor.mockResolvedValueOnce({ kind: "forbidden" });
    const forbidden = await POST(postRequest());
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({
      ok: false,
      error: "forbidden",
      message: "Only administrators can manage user sessions.",
    });
    expect(mocks.checkAdminMutationRateLimit).not.toHaveBeenCalled();
    expect(mocks.revokeUserSessions).not.toHaveBeenCalled();
  });

  it("returns 429 with Retry-After before reading the body when rate limited", async () => {
    mocks.checkAdminMutationRateLimit.mockResolvedValueOnce({
      allowed: false,
      retryAfterSeconds: 30,
      scope: "admin-mutation-ip",
    });
    const response = await POST(postRequest({ invalid: true }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: false, error: "rate_limited" });
    expect(mocks.revokeUserSessions).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed or invalid bodies and 413 for oversized ones", async () => {
    const invalidJson = await POST(postRequest("{not-json"));
    expect(invalidJson.status).toBe(400);
    expect(await invalidJson.json()).toEqual({ ok: false, error: "invalid_json" });

    const wrongAction = await POST(postRequest({ action: "ban", userId: TARGET_ID }));
    expect(wrongAction.status).toBe(400);
    expect(await wrongAction.json()).toMatchObject({
      ok: false,
      error: "invalid_body",
      fields: ["action"],
    });

    const badId = await POST(postRequest({ action: "revoke_sessions", userId: "nope" }));
    expect(badId.status).toBe(400);
    expect(await badId.json()).toMatchObject({
      ok: false,
      error: "invalid_body",
      fields: ["userId"],
    });

    const huge = await POST(postRequest({ pad: "x".repeat(20_000) }));
    expect(huge.status).toBe(413);
    expect(await huge.json()).toEqual({ ok: false, error: "payload_too_large" });
    expect(mocks.revokeUserSessions).not.toHaveBeenCalled();
  });

  it("revokes sessions for a fresh admin with an optional trimmed reason", async () => {
    const response = await POST(
      postRequest({ action: "revoke_sessions", userId: TARGET_ID, reason: "  lost laptop  " }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: true,
      kind: "revoked",
      revokedCount: 2,
      user: USER,
    });
    expect(mocks.checkAdminMutationRateLimit).toHaveBeenCalledWith(
      { db: {} },
      { userId: ADMIN_ID, ip: "203.0.113.5" },
    );
    expect(mocks.revokeUserSessions).toHaveBeenCalledWith(
      { db: {} },
      {
        actorId: ADMIN_ID,
        targetUserId: TARGET_ID,
        reason: "lost laptop",
        now: expect.any(Date),
      },
    );
  });

  it("maps already, actor, self and not-found outcomes", async () => {
    mocks.revokeUserSessions.mockResolvedValueOnce({
      kind: "already",
      revokedCount: 0,
      user: USER,
    });
    const already = await POST(postRequest());
    expect(already.status).toBe(200);
    expect(await already.json()).toMatchObject({ ok: true, kind: "already", revokedCount: 0 });

    mocks.revokeUserSessions.mockResolvedValueOnce({ kind: "actor_not_found" });
    expect((await POST(postRequest())).status).toBe(401);

    mocks.revokeUserSessions.mockResolvedValueOnce({ kind: "actor_forbidden" });
    const forbidden = await POST(postRequest());
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ ok: false, error: "forbidden" });

    mocks.revokeUserSessions.mockResolvedValueOnce({ kind: "target_not_found" });
    const missing = await POST(postRequest());
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      ok: false,
      error: "target_not_found",
      message: "User not found.",
    });

    mocks.revokeUserSessions.mockResolvedValueOnce({ kind: "cannot_revoke_self" });
    const self = await POST(postRequest());
    expect(self.status).toBe(400);
    expect(await self.json()).toEqual({
      ok: false,
      error: "cannot_revoke_self",
      message: "You cannot sign out your own sessions from here. Use Sign out instead.",
    });
  });

  it("maps query and unexpected errors to no-store JSON", async () => {
    mocks.revokeUserSessions.mockRejectedValueOnce(new mocks.QueryInputError("bad"));
    const invalid = await POST(postRequest());
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("cache-control")).toBe("no-store");
    expect(await invalid.json()).toEqual({ ok: false, error: "invalid_request" });

    const failure = new Error("db down");
    mocks.revokeUserSessions.mockRejectedValueOnce(failure);
    const failed = await POST(postRequest());
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ ok: false, error: "internal_error" });
    expect(mocks.logRouteFailure).toHaveBeenCalledWith("/api/admin/users", failure);
  });
});
