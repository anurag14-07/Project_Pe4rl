import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadWebEnv: vi.fn(() => ({ SITE_URL: "https://osquest.test" })),
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({ db: {} })),
  listUnreadNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
  consumeRateLimit: vi.fn(),
  QueryInputError: class QueryInputError extends Error {},
}));

vi.mock("@osquest/config", () => ({ loadWebEnv: mocks.loadWebEnv }));
vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@osquest/db")>();
  return {
    ...actual,
    listUnreadNotifications: mocks.listUnreadNotifications,
    markNotificationRead: mocks.markNotificationRead,
    markAllNotificationsRead: mocks.markAllNotificationsRead,
    consumeRateLimit: mocks.consumeRateLimit,
    QueryInputError: mocks.QueryInputError,
  };
});

import { GET, POST } from "./route";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const NOTIFICATION_ID = "22222222-2222-4222-8222-222222222222";

function postRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://osquest.test/api/notifications", {
    method: "POST",
    headers: {
      origin: "https://osquest.test",
      host: "osquest.test",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  mocks.loadWebEnv.mockReturnValue({ SITE_URL: "https://osquest.test" });
  mocks.getDb.mockReturnValue({ db: {} });
  mocks.getClaimActor.mockResolvedValue({
    kind: "authenticated",
    actor: { id: USER_ID, login: "octocat", githubId: "583231" },
  });
  mocks.listUnreadNotifications.mockResolvedValue([
    {
      id: NOTIFICATION_ID,
      kind: "points_awarded",
      title: "Points awarded",
      body: "+120 points for a merged PR.",
      href: "/points",
      payload: { secret: "do-not-leak" },
      readAt: null,
      createdAt: "2026-12-19T12:00:00.000Z",
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      kind: "decoration_unlocked",
      title: "Decoration unlocked",
      body: "First Merge.",
      href: "https://evil.example/phish",
      payload: {},
      readAt: null,
      createdAt: "2026-12-19T11:00:00.000Z",
    },
  ]);
  mocks.markNotificationRead.mockResolvedValue({ kind: "ok" });
  mocks.markAllNotificationsRead.mockResolvedValue(2);
  mocks.consumeRateLimit.mockResolvedValue({
    allowed: true,
    limit: 120,
    remaining: 119,
    retryAfterSeconds: 0,
  });
});

describe("GET /api/notifications", () => {
  it("returns 401 and 403 for unauthenticated and banned accounts", async () => {
    mocks.getClaimActor.mockResolvedValueOnce({ kind: "unauthenticated" });
    const signedOut = await GET();
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({ ok: false, error: "unauthenticated" });

    mocks.getClaimActor.mockResolvedValueOnce({ kind: "banned" });
    const banned = await GET();
    expect(banned.status).toBe(403);
    expect(await banned.json()).toEqual({ ok: false, error: "banned" });
    expect(mocks.listUnreadNotifications).not.toHaveBeenCalled();
  });

  it("returns trimmed unread notifications with only safe relative hrefs", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.listUnreadNotifications).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      limit: 5,
    });
    expect(await response.json()).toEqual({
      ok: true,
      notifications: [
        {
          id: NOTIFICATION_ID,
          kind: "points_awarded",
          title: "Points awarded",
          body: "+120 points for a merged PR.",
          href: "/points",
          createdAt: "2026-12-19T12:00:00.000Z",
        },
        {
          id: "33333333-3333-4333-8333-333333333333",
          kind: "decoration_unlocked",
          title: "Decoration unlocked",
          body: "First Merge.",
          href: null,
          createdAt: "2026-12-19T11:00:00.000Z",
        },
      ],
    });
  });

  it("returns 429 with Retry-After when the user read bucket is exhausted", async () => {
    mocks.consumeRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 120,
      remaining: 0,
      retryAfterSeconds: 15,
    });
    const response = await GET();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("15");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: false, error: "rate_limited" });
    expect(mocks.listUnreadNotifications).not.toHaveBeenCalled();
  });

  it("returns 500 on unexpected errors without leaking details", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.listUnreadNotifications.mockRejectedValue(new Error("db down"));
    const response = await GET();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "internal_error" });
    consoleError.mockRestore();
  });
});

describe("POST /api/notifications", () => {
  it("rejects cross-origin requests before auth or DB work", async () => {
    const response = await POST(
      postRequest({ action: "read_all" }, { origin: "https://evil.test" }),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ ok: false, error: "invalid_origin" });
    expect(mocks.getClaimActor).not.toHaveBeenCalled();
  });

  it("rejects non-JSON content types", async () => {
    const response = await POST(
      postRequest({ action: "read_all" }, { "content-type": "text/plain" }),
    );
    expect(response.status).toBe(415);
  });

  it("returns 401/403 for signed-out and banned accounts", async () => {
    mocks.getClaimActor.mockResolvedValueOnce({ kind: "unauthenticated" });
    const signedOut = await POST(postRequest({ action: "read_all" }));
    expect(signedOut.status).toBe(401);

    mocks.getClaimActor.mockResolvedValueOnce({ kind: "banned" });
    const banned = await POST(postRequest({ action: "read_all" }));
    expect(banned.status).toBe(403);
    expect(mocks.markAllNotificationsRead).not.toHaveBeenCalled();
  });

  it("marks one owned notification read and handles missing rows", async () => {
    const ok = await POST(postRequest({ action: "read", id: NOTIFICATION_ID }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    expect(mocks.markNotificationRead).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      notificationId: NOTIFICATION_ID,
      now: expect.any(Date),
    });

    mocks.markNotificationRead.mockResolvedValueOnce({ kind: "not_found" });
    const missing = await POST(postRequest({ action: "read", id: NOTIFICATION_ID }));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ ok: false, error: "not_found" });
  });

  it("marks all unread notifications read and returns the updated count", async () => {
    const response = await POST(postRequest({ action: "read_all" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, updated: 2 });
    expect(mocks.markAllNotificationsRead).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      now: expect.any(Date),
    });
  });

  it("returns 429 with Retry-After before reading the body when the write bucket is full", async () => {
    mocks.consumeRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 120,
      remaining: 0,
      retryAfterSeconds: 30,
    });
    const response = await POST(postRequest({ action: "read_all" }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(await response.json()).toEqual({ ok: false, error: "rate_limited" });
    expect(mocks.markAllNotificationsRead).not.toHaveBeenCalled();
  });

  it("validates the narrow mutation payload with zod", async () => {
    const badId = await POST(postRequest({ action: "read", id: "not-a-uuid" }));
    expect(badId.status).toBe(400);
    expect(await badId.json()).toEqual({ ok: false, error: "invalid_body", fields: ["id"] });

    const extra = await POST(postRequest({ action: "read_all", extra: true }));
    expect(extra.status).toBe(400);
    expect(await extra.json()).toEqual({
      ok: false,
      error: "invalid_body",
      fields: ["(root)"],
    });

    const badJson = await POST(
      new Request("https://osquest.test/api/notifications", {
        method: "POST",
        headers: {
          origin: "https://osquest.test",
          host: "osquest.test",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: "{",
      }),
    );
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ ok: false, error: "invalid_json" });
    expect(mocks.markNotificationRead).not.toHaveBeenCalled();
    expect(mocks.markAllNotificationsRead).not.toHaveBeenCalled();
  });

  it("maps QueryInputError to 400 and unexpected errors to 500", async () => {
    mocks.markAllNotificationsRead.mockRejectedValueOnce(new mocks.QueryInputError("bad"));
    const invalid = await POST(postRequest({ action: "read_all" }));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ ok: false, error: "invalid_request" });

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.markAllNotificationsRead.mockRejectedValueOnce(new Error("boom"));
    const failed = await POST(postRequest({ action: "read_all" }));
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ ok: false, error: "internal_error" });
    consoleError.mockRestore();
  });
});
