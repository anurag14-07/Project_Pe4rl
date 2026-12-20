import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadWebEnv: vi.fn(() => ({ SITE_URL: "https://osquest.test" })),
  getAdminActor: vi.fn(),
  getDb: vi.fn(() => ({ db: {} })),
  createOrGetDiscoveryRequest: vi.fn(),
  getLatestDiscoveryRequest: vi.fn(),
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
    createOrGetDiscoveryRequest: mocks.createOrGetDiscoveryRequest,
    getLatestDiscoveryRequest: mocks.getLatestDiscoveryRequest,
  };
});

import { GET, POST } from "./route";

const ADMIN_ID = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR = {
  kind: "admin" as const,
  actor: { id: ADMIN_ID, githubId: "700001", login: "octocat" },
};
const NOW = new Date("2026-12-21T12:00:00.000Z");

function dbRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: REQUEST_ID,
    requestedBy: ADMIN_ID,
    status: "queued",
    requestedAt: NOW,
    startedAt: null,
    finishedAt: null,
    resultLimit: 50,
    stats: {},
    errorMessage: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function postRequest(
  body: unknown = {},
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
  return new Request("https://osquest.test/api/admin/discovery", init);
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
  mocks.getLatestDiscoveryRequest.mockResolvedValue(null);
  mocks.createOrGetDiscoveryRequest.mockResolvedValue({
    kind: "created",
    request: dbRequest(),
  });
});

describe("GET /api/admin/discovery", () => {
  it("returns 401 and 403 for unauthenticated and non-admin callers without querying data", async () => {
    mocks.getAdminActor.mockResolvedValueOnce({ kind: "unauthenticated" });
    const signedOut = await GET();
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers.get("cache-control")).toBe("no-store");
    expect(await signedOut.json()).toEqual({
      ok: false,
      error: "unauthenticated",
      message: "Sign in with GitHub to continue.",
    });

    mocks.getAdminActor.mockResolvedValueOnce({ kind: "forbidden" });
    const forbidden = await GET();
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({
      ok: false,
      error: "forbidden",
      message: "Only administrators can view repository searches.",
    });
    expect(mocks.getLatestDiscoveryRequest).not.toHaveBeenCalled();
  });

  it("returns the latest request and candidates for a fresh admin", async () => {
    mocks.getLatestDiscoveryRequest.mockResolvedValue({
      request: dbRequest({
        status: "completed",
        startedAt: new Date("2026-12-21T12:01:00.000Z"),
        finishedAt: new Date("2026-12-21T12:02:00.000Z"),
        stats: { stored: 1, candidatesFound: 3 },
      }),
      items: [
        {
          position: 1,
          createdAt: new Date("2026-12-21T12:02:00.000Z"),
          repo: { id: "33333333-3333-4333-8333-333333333333", fullName: "octocat/hello" },
        },
      ],
    });
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: true,
      latest: {
        request: {
          id: REQUEST_ID,
          status: "completed",
          requestedAt: NOW.toISOString(),
          startedAt: "2026-12-21T12:01:00.000Z",
          finishedAt: "2026-12-21T12:02:00.000Z",
          resultLimit: 50,
          stats: { stored: 1, candidatesFound: 3 },
          errorMessage: null,
        },
        items: [
          {
            position: 1,
            createdAt: "2026-12-21T12:02:00.000Z",
            repo: { id: "33333333-3333-4333-8333-333333333333", fullName: "octocat/hello" },
          },
        ],
      },
    });
  });

  it("returns null latest before the first request", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, latest: null });
  });

  it("maps query input errors to 400 and unexpected errors to a logged 500", async () => {
    mocks.getLatestDiscoveryRequest.mockRejectedValueOnce(new mocks.QueryInputError("bad"));
    const invalid = await GET();
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ ok: false, error: "invalid_request" });

    const failure = new Error("db down");
    mocks.getLatestDiscoveryRequest.mockRejectedValueOnce(failure);
    const failed = await GET();
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ ok: false, error: "internal_error" });
    expect(mocks.logRouteFailure).toHaveBeenCalledWith("/api/admin/discovery", failure);
  });
});

describe("POST /api/admin/discovery", () => {
  it("rejects cross-origin, cross-site, non-JSON and non-POST requests before auth or rate limiting", async () => {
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
    expect(mocks.createOrGetDiscoveryRequest).not.toHaveBeenCalled();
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
      message: "Only administrators can find repositories.",
    });
    expect(mocks.checkAdminMutationRateLimit).not.toHaveBeenCalled();
    expect(mocks.createOrGetDiscoveryRequest).not.toHaveBeenCalled();
  });

  it("returns 429 with Retry-After before reading the body when rate limited", async () => {
    mocks.checkAdminMutationRateLimit.mockResolvedValueOnce({
      allowed: false,
      retryAfterSeconds: 42,
      scope: "admin-mutation-ip",
    });
    const response = await POST(postRequest({ invalid: true }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: false, error: "rate_limited" });
    expect(mocks.createOrGetDiscoveryRequest).not.toHaveBeenCalled();
  });

  it("requires a strict bounded empty-object JSON body", async () => {
    const invalidJson = await POST(postRequest("{not-json"));
    expect(invalidJson.status).toBe(400);
    expect(await invalidJson.json()).toEqual({ ok: false, error: "invalid_json" });

    const extra = await POST(postRequest({ force: true }));
    expect(extra.status).toBe(400);
    expect(await extra.json()).toEqual({
      ok: false,
      error: "invalid_body",
      fields: ["(root)"],
    });

    const huge = await POST(postRequest({ pad: "x".repeat(9000) }));
    expect(huge.status).toBe(413);
    expect(await huge.json()).toEqual({ ok: false, error: "payload_too_large" });
    expect(mocks.createOrGetDiscoveryRequest).not.toHaveBeenCalled();
  });

  it("queues or reuses a discovery request for a fresh admin", async () => {
    const response = await POST(postRequest({}));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: true,
      kind: "created",
      request: {
        id: REQUEST_ID,
        status: "queued",
        requestedAt: NOW.toISOString(),
        startedAt: null,
        finishedAt: null,
        resultLimit: 50,
        stats: {},
        errorMessage: null,
      },
    });
    expect(mocks.getAdminActor).toHaveBeenCalledTimes(1);
    expect(mocks.checkAdminMutationRateLimit).toHaveBeenCalledWith(
      { db: {} },
      { userId: ADMIN_ID, ip: "203.0.113.5" },
    );
    expect(mocks.createOrGetDiscoveryRequest).toHaveBeenCalledWith(
      { db: {} },
      { actorId: ADMIN_ID, now: expect.any(Date) },
    );

    mocks.createOrGetDiscoveryRequest.mockResolvedValueOnce({
      kind: "existing",
      request: dbRequest({ status: "running", startedAt: NOW }),
    });
    const repeated = await POST(postRequest({}));
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({
      ok: true,
      kind: "existing",
      request: { status: "running", startedAt: NOW.toISOString() },
    });
  });

  it("maps actor re-check failures and query/route errors", async () => {
    mocks.createOrGetDiscoveryRequest.mockResolvedValueOnce({ kind: "actor_not_found" });
    expect((await POST(postRequest({}))).status).toBe(401);

    mocks.createOrGetDiscoveryRequest.mockResolvedValueOnce({ kind: "actor_forbidden" });
    const forbidden = await POST(postRequest({}));
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ ok: false, error: "forbidden" });

    mocks.createOrGetDiscoveryRequest.mockRejectedValueOnce(new mocks.QueryInputError("bad"));
    const invalid = await POST(postRequest({}));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ ok: false, error: "invalid_request" });

    const failure = new Error("db down");
    mocks.createOrGetDiscoveryRequest.mockRejectedValueOnce(failure);
    const failed = await POST(postRequest({}));
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ ok: false, error: "internal_error" });
    expect(mocks.logRouteFailure).toHaveBeenCalledWith("/api/admin/discovery", failure);
  });
});
