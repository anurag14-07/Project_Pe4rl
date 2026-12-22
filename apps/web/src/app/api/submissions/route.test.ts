import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadWebEnv: vi.fn(() => ({ SITE_URL: "https://osquest.test" })),
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({ db: {} })),
  createSubmission: vi.fn(),
  checkSubmissionRateLimit: vi.fn(),
  clientIpFromHeaders: vi.fn(() => "203.0.113.5"),
  logRouteFailure: vi.fn(),
  QueryInputError: class QueryInputError extends Error {},
}));

vi.mock("@osquest/config", () => ({ loadWebEnv: mocks.loadWebEnv }));
vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/rate-limit", () => ({
  checkSubmissionRateLimit: mocks.checkSubmissionRateLimit,
  clientIpFromHeaders: mocks.clientIpFromHeaders,
}));
vi.mock("@/lib/logger", () => ({ logRouteFailure: mocks.logRouteFailure }));
vi.mock("@osquest/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@osquest/db")>();
  return {
    ...actual,
    QueryInputError: mocks.QueryInputError,
    createSubmission: mocks.createSubmission,
  };
});

import { POST } from "./route";

const USER_ID = "22222222-2222-4222-8222-222222222222";
const SUBMISSION_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-21T12:00:00.000Z");
const DESCRIPTION =
  "A welcoming TypeScript project with clear contributor docs and starter issues.";
const AUTHENTICATED = {
  kind: "authenticated" as const,
  actor: { id: USER_ID, login: "octocat", githubId: "1" },
};

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    projectName: "Starter Kit",
    repoUrl: "https://github.com/octocat/starter-kit",
    description: DESCRIPTION,
    wantedSupport: "Help reviewing starter issues and documentation.",
    ...overrides,
  };
}

function postRequest(
  body: unknown = validBody(),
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
  if (method !== "GET") init.body = typeof body === "string" ? body : JSON.stringify(body);
  return new Request("https://osquest.test/api/submissions", init);
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  mocks.loadWebEnv.mockReturnValue({ SITE_URL: "https://osquest.test" });
  mocks.getDb.mockReturnValue({ db: {} });
  mocks.clientIpFromHeaders.mockReturnValue("203.0.113.5");
  mocks.getClaimActor.mockResolvedValue(AUTHENTICATED);
  mocks.checkSubmissionRateLimit.mockResolvedValue({ allowed: true });
  mocks.createSubmission.mockResolvedValue({
    kind: "created",
    submission: {
      id: SUBMISSION_ID,
      projectName: "Starter Kit",
      fullName: "octocat/starter-kit",
      status: "pending",
      checkState: "queued",
      createdAt: NOW,
    },
  });
});

describe("POST /api/submissions", () => {
  it("blocks cross-origin, cross-site, non-JSON and non-POST requests before auth", async () => {
    const crossOrigin = await POST(postRequest(validBody(), { origin: "https://evil.test" }));
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toEqual({ ok: false, error: "invalid_origin" });

    const crossSite = await POST(postRequest(validBody(), { "sec-fetch-site": "cross-site" }));
    expect(crossSite.status).toBe(403);
    expect(await crossSite.json()).toEqual({ ok: false, error: "cross_site_request" });

    const plain = await POST(postRequest(validBody(), { "content-type": "text/plain" }));
    expect(plain.status).toBe(415);
    expect(await plain.json()).toEqual({ ok: false, error: "invalid_content_type" });

    const wrongMethod = await POST(postRequest(validBody(), {}, "GET"));
    expect(wrongMethod.status).toBe(405);
    expect(await wrongMethod.json()).toEqual({ ok: false, error: "method_not_allowed" });

    expect(mocks.getClaimActor).not.toHaveBeenCalled();
    expect(mocks.checkSubmissionRateLimit).not.toHaveBeenCalled();
    expect(mocks.createSubmission).not.toHaveBeenCalled();
  });

  it("requires a fresh non-banned account before rate limiting", async () => {
    mocks.getClaimActor.mockResolvedValueOnce({ kind: "unauthenticated" });
    const signedOut = await POST(postRequest());
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toMatchObject({ ok: false, error: "unauthenticated" });

    mocks.getClaimActor.mockResolvedValueOnce({ kind: "banned" });
    const banned = await POST(postRequest());
    expect(banned.status).toBe(403);
    expect(await banned.json()).toMatchObject({ ok: false, error: "banned" });
    expect(mocks.checkSubmissionRateLimit).not.toHaveBeenCalled();
  });

  it("returns 429 with Retry-After before reading the body", async () => {
    mocks.checkSubmissionRateLimit.mockResolvedValueOnce({
      allowed: false,
      retryAfterSeconds: 45,
      scope: "submission-user",
    });
    const response = await POST(postRequest({ broken: true }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("45");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: false, error: "rate_limited" });
    expect(mocks.createSubmission).not.toHaveBeenCalled();
  });

  it("rejects malformed, oversized and invalid form bodies", async () => {
    const invalidJson = await POST(postRequest("{not-json"));
    expect(invalidJson.status).toBe(400);
    expect(await invalidJson.json()).toEqual({ ok: false, error: "invalid_json" });

    const huge = await POST(postRequest({ pad: "x".repeat(20_000) }));
    expect(huge.status).toBe(413);
    expect(await huge.json()).toEqual({ ok: false, error: "payload_too_large" });

    const shortDescription = await POST(postRequest(validBody({ description: "too short" })));
    expect(shortDescription.status).toBe(400);
    expect(await shortDescription.json()).toMatchObject({
      ok: false,
      error: "invalid_body",
      fields: ["description"],
    });
    expect(mocks.createSubmission).not.toHaveBeenCalled();
  });

  it("creates the queued submission and returns 201", async () => {
    const response = await POST(postRequest());
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      ok: true,
      kind: "created",
      submission: { id: SUBMISSION_ID, status: "pending", checkState: "queued" },
    });
    expect(mocks.checkSubmissionRateLimit).toHaveBeenCalledWith(
      { db: {} },
      { userId: USER_ID, ip: "203.0.113.5" },
    );
    expect(mocks.createSubmission).toHaveBeenCalledWith(
      { db: {} },
      {
        userId: USER_ID,
        repoUrl: "https://github.com/octocat/starter-kit",
        pitch: DESCRIPTION,
        projectName: "Starter Kit",
        wantedSupport: "Help reviewing starter issues and documentation.",
        submitterDeclaredMaintainer: false,
        now: expect.any(Date),
      },
    );
  });

  it("maps db ownership conflicts and unexpected errors", async () => {
    mocks.createSubmission.mockResolvedValueOnce({
      kind: "not_owner",
      message: "You do not own this repository.",
    });
    const notOwner = await POST(postRequest());
    expect(notOwner.status).toBe(403);
    expect(await notOwner.json()).toEqual({
      ok: false,
      error: "not_owner",
      message: "You do not own this repository.",
    });

    mocks.createSubmission.mockResolvedValueOnce({ kind: "already_listed" });
    const listed = await POST(postRequest());
    expect(listed.status).toBe(409);
    expect(await listed.json()).toMatchObject({ ok: false, error: "already_listed" });

    mocks.createSubmission.mockRejectedValueOnce(new mocks.QueryInputError("bad input"));
    const invalid = await POST(postRequest());
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ ok: false, error: "invalid_request" });

    const failure = new Error("db down");
    mocks.createSubmission.mockRejectedValueOnce(failure);
    const failed = await POST(postRequest());
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ ok: false, error: "internal_error" });
    expect(mocks.logRouteFailure).toHaveBeenCalledWith("/api/submissions", failure);
  });
});
