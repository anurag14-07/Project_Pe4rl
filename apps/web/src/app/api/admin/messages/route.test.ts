import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadWebEnv: vi.fn(() => ({ SITE_URL: "https://osquest.test" })),
  getAdminActor: vi.fn(),
  getDb: vi.fn(() => ({ db: {} })),
  sendAdminMessage: vi.fn(),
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
    sendAdminMessage: mocks.sendAdminMessage,
  };
});

import { POST } from "./route";

const ADMIN_ID = "22222222-2222-4222-8222-222222222222";
const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-21T12:00:00.000Z");
const ACTOR = {
  kind: "admin" as const,
  actor: { id: ADMIN_ID, githubId: "700001", login: "octocat" },
};

function postRequest(
  body: unknown = { audience: "all", body: "A message for everyone." },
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
  return new Request("https://osquest.test/api/admin/messages", init);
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
  mocks.sendAdminMessage.mockResolvedValue({
    kind: "sent",
    recipientCount: 3,
    message: {
      id: MESSAGE_ID,
      audience: "all",
      body: "A message for everyone.",
      senderLogin: "octocat",
      targetLogin: null,
      createdAt: NOW,
    },
  });
});

describe("POST /api/admin/messages", () => {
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
    expect(mocks.sendAdminMessage).not.toHaveBeenCalled();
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
      message: "Only administrators can send messages.",
    });
    expect(mocks.checkAdminMutationRateLimit).not.toHaveBeenCalled();
    expect(mocks.sendAdminMessage).not.toHaveBeenCalled();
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
    expect(mocks.sendAdminMessage).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed or invalid bodies and 413 for oversized ones", async () => {
    const invalidJson = await POST(postRequest("{not-json"));
    expect(invalidJson.status).toBe(400);
    expect(await invalidJson.json()).toEqual({ ok: false, error: "invalid_json" });

    const short = await POST(postRequest({ audience: "all", body: "no" }));
    expect(short.status).toBe(400);
    expect(await short.json()).toMatchObject({
      ok: false,
      error: "invalid_body",
      fields: ["body"],
    });

    const missingLogin = await POST(
      postRequest({ audience: "user", body: "A valid direct message." }),
    );
    expect(missingLogin.status).toBe(400);
    expect(await missingLogin.json()).toMatchObject({
      ok: false,
      error: "invalid_body",
      fields: ["targetLogin"],
    });

    const huge = await POST(postRequest({ pad: "x".repeat(20_000) }));
    expect(huge.status).toBe(413);
    expect(await huge.json()).toEqual({ ok: false, error: "payload_too_large" });
    expect(mocks.sendAdminMessage).not.toHaveBeenCalled();
  });

  it("sends an in-app message for a fresh admin and returns the summary", async () => {
    const response = await POST(postRequest({ audience: "all", body: "A message for everyone." }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: true,
      kind: "sent",
      recipientCount: 3,
      message: {
        id: MESSAGE_ID,
        audience: "all",
        body: "A message for everyone.",
        senderLogin: "octocat",
        targetLogin: null,
        createdAt: NOW.toISOString(),
      },
    });
    expect(mocks.checkAdminMutationRateLimit).toHaveBeenCalledWith(
      { db: {} },
      { userId: ADMIN_ID, ip: "203.0.113.5" },
    );
    expect(mocks.sendAdminMessage).toHaveBeenCalledWith(
      { db: {} },
      {
        actorId: ADMIN_ID,
        audience: "all",
        body: "A message for everyone.",
        now: expect.any(Date),
      },
    );
  });

  it("forwards a direct message target and maps missing target to 404", async () => {
    mocks.sendAdminMessage.mockResolvedValueOnce({
      kind: "sent",
      recipientCount: 1,
      message: {
        id: MESSAGE_ID,
        audience: "user",
        body: "Hello octocat, thanks for helping.",
        senderLogin: "octocat",
        targetLogin: "octocat",
        createdAt: NOW,
      },
    });
    const dm = await POST(
      postRequest({
        audience: "user",
        targetLogin: "octocat",
        body: "Hello octocat, thanks for helping.",
      }),
    );
    expect(dm.status).toBe(200);
    expect(await dm.json()).toMatchObject({
      ok: true,
      recipientCount: 1,
      message: { audience: "user", targetLogin: "octocat" },
    });
    expect(mocks.sendAdminMessage).toHaveBeenLastCalledWith(
      { db: {} },
      expect.objectContaining({
        audience: "user",
        targetLogin: "octocat",
      }),
    );

    mocks.sendAdminMessage.mockResolvedValueOnce({ kind: "target_not_found", login: "ghost" });
    const missing = await POST(
      postRequest({
        audience: "user",
        targetLogin: "ghost",
        body: "Hello ghost, thanks for helping.",
      }),
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      ok: false,
      error: "target_not_found",
      message: "No active MUGEN member found with GitHub username @ghost.",
    });
  });

  it("maps execution actor failures and query/unexpected errors", async () => {
    mocks.sendAdminMessage.mockResolvedValueOnce({ kind: "actor_not_found" });
    expect((await POST(postRequest())).status).toBe(401);

    mocks.sendAdminMessage.mockResolvedValueOnce({ kind: "actor_forbidden" });
    const forbidden = await POST(postRequest());
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ ok: false, error: "forbidden" });

    mocks.sendAdminMessage.mockRejectedValueOnce(new mocks.QueryInputError("bad"));
    const invalid = await POST(postRequest());
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ ok: false, error: "invalid_request" });

    const failure = new Error("db down");
    mocks.sendAdminMessage.mockRejectedValueOnce(failure);
    const failed = await POST(postRequest());
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ ok: false, error: "internal_error" });
    expect(mocks.logRouteFailure).toHaveBeenCalledWith("/api/admin/messages", failure);
  });
});
