import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({ db: {} })),
  exportAccount: vi.fn(),
  consumeRateLimit: vi.fn(),
  QueryInputError: class QueryInputError extends Error {},
}));

vi.mock("@osquest/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@osquest/db")>();
  return {
    ...actual,
    exportAccount: mocks.exportAccount,
    consumeRateLimit: mocks.consumeRateLimit,
    QueryInputError: mocks.QueryInputError,
  };
});
vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));

import { GET } from "./route";

const USER_ID = "11111111-1111-4111-8111-111111111111";

const EXPORT_DATA = {
  formatVersion: 1,
  exportedAt: "2026-12-20T12:00:00.000Z",
  user: { id: USER_ID, login: "octocat" },
};

function request(): Request {
  return new Request("https://osquest.test/api/account/export", {
    method: "GET",
    headers: { "x-forwarded-for": "203.0.113.5" },
  });
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  mocks.getDb.mockReturnValue({ db: {} });
  mocks.getClaimActor.mockResolvedValue({
    kind: "authenticated",
    actor: { id: USER_ID, login: "octocat", githubId: "583231" },
  });
  mocks.consumeRateLimit.mockResolvedValue({
    allowed: true,
    limit: 5,
    remaining: 4,
    retryAfterSeconds: 0,
  });
  mocks.exportAccount.mockResolvedValue({ kind: "ok", data: EXPORT_DATA });
});

describe("GET /api/account/export", () => {
  it("returns 401/403 for signed-out and banned callers", async () => {
    mocks.getClaimActor.mockResolvedValueOnce({ kind: "unauthenticated" });
    const signedOut = await GET(request());
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({ ok: false, error: "unauthenticated" });
    expect(mocks.exportAccount).not.toHaveBeenCalled();

    mocks.getClaimActor.mockResolvedValueOnce({ kind: "banned" });
    const banned = await GET(request());
    expect(banned.status).toBe(403);
    expect(await banned.json()).toEqual({ ok: false, error: "banned" });
    expect(mocks.exportAccount).not.toHaveBeenCalled();
  });

  it("downloads the owner export as a no-store JSON attachment", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="osquest-export.json"',
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.json()).toEqual(EXPORT_DATA);
    expect(mocks.consumeRateLimit).toHaveBeenCalledWith(
      { db: {} },
      expect.objectContaining({
        bucketKey: expect.stringMatching(/^account-export-ip:/),
        limit: 20,
        windowSeconds: 3600,
      }),
    );
    expect(mocks.exportAccount).toHaveBeenCalledWith(
      { db: {} },
      { userId: USER_ID, now: expect.any(Date) },
    );
  });

  it("returns 429 with Retry-After when either account export bucket is full", async () => {
    mocks.consumeRateLimit
      .mockResolvedValueOnce({ allowed: true, limit: 20, remaining: 19, retryAfterSeconds: 0 })
      .mockResolvedValueOnce({ allowed: false, limit: 5, remaining: 0, retryAfterSeconds: 900 });
    const response = await GET(request());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("900");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: false, error: "rate_limited" });
    expect(mocks.exportAccount).not.toHaveBeenCalled();
  });

  it("maps missing/deleted accounts and unexpected failures", async () => {
    mocks.exportAccount.mockResolvedValueOnce({ kind: "not_found" });
    expect((await GET(request())).status).toBe(404);

    mocks.exportAccount.mockResolvedValueOnce({ kind: "deleted" });
    const deleted = await GET(request());
    expect(deleted.status).toBe(410);
    expect(await deleted.json()).toEqual({ ok: false, error: "account_deleted" });

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.exportAccount.mockRejectedValueOnce(new Error("db down"));
    const failed = await GET(request());
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ ok: false, error: "internal_error" });
    consoleError.mockRestore();
  });
});
