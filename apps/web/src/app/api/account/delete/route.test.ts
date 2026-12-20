import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadWebEnv: vi.fn(() => ({ SITE_URL: "https://osquest.test" })),
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({ db: {} })),
  deleteAccount: vi.fn(),
  signOut: vi.fn(),
  consumeRateLimit: vi.fn(),
  QueryInputError: class QueryInputError extends Error {},
}));

vi.mock("@osquest/config", () => ({ loadWebEnv: mocks.loadWebEnv }));
vi.mock("@osquest/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@osquest/db")>();
  return {
    ...actual,
    deleteAccount: mocks.deleteAccount,
    consumeRateLimit: mocks.consumeRateLimit,
    QueryInputError: mocks.QueryInputError,
  };
});
vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@/auth", () => ({ getAuth: () => ({ signOut: mocks.signOut }) }));

import { POST } from "./route";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-20T12:00:00.000Z");

function postRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://osquest.test/api/account/delete", {
    method: "POST",
    headers: {
      origin: "https://osquest.test",
      host: "osquest.test",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.5",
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
  mocks.consumeRateLimit.mockResolvedValue({
    allowed: true,
    limit: 3,
    remaining: 2,
    retryAfterSeconds: 0,
  });
  mocks.deleteAccount.mockResolvedValue({ kind: "deleted", deletedAt: NOW });
  mocks.signOut.mockResolvedValue(undefined);
});

describe("POST /api/account/delete", () => {
  it("rejects cross-origin and non-JSON requests before auth or DB work", async () => {
    const crossOrigin = await POST(
      postRequest({ confirm: "DELETE" }, { origin: "https://evil.test" }),
    );
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toEqual({ ok: false, error: "invalid_origin" });

    const plain = await POST(postRequest({ confirm: "DELETE" }, { "content-type": "text/plain" }));
    expect(plain.status).toBe(415);
    expect(mocks.getClaimActor).not.toHaveBeenCalled();
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });

  it("returns 401/403 for signed-out and banned callers", async () => {
    mocks.getClaimActor.mockResolvedValueOnce({ kind: "unauthenticated" });
    expect((await POST(postRequest({ confirm: "DELETE" }))).status).toBe(401);

    mocks.getClaimActor.mockResolvedValueOnce({ kind: "banned" });
    expect((await POST(postRequest({ confirm: "DELETE" }))).status).toBe(403);
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });

  it("requires a bounded strict JSON body with the exact DELETE confirmation", async () => {
    const missing = await POST(postRequest({}));
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({
      ok: false,
      error: "invalid_body",
      fields: ["confirm"],
    });

    const extra = await POST(postRequest({ confirm: "DELETE", extra: true }));
    expect(extra.status).toBe(400);

    const huge = await POST(postRequest({ confirm: "DELETE", pad: "x".repeat(2000) }));
    expect(huge.status).toBe(413);
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });

  it("returns 429 with Retry-After before parsing the body when limited", async () => {
    mocks.consumeRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 10,
      remaining: 0,
      retryAfterSeconds: 120,
    });
    const response = await POST(postRequest({ confirm: "DELETE" }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("120");
    expect(await response.json()).toEqual({ ok: false, error: "rate_limited" });
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });

  it("deletes idempotently, clears the session cookie, and returns 200", async () => {
    const response = await POST(postRequest({ confirm: "DELETE" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, deleted: true, kind: "deleted" });
    expect(mocks.deleteAccount).toHaveBeenCalledWith(
      { db: {} },
      { userId: USER_ID, now: expect.any(Date) },
    );
    expect(mocks.signOut).toHaveBeenCalledWith({ redirect: false });

    mocks.deleteAccount.mockResolvedValueOnce({ kind: "already_deleted", deletedAt: NOW });
    const repeated = await POST(postRequest({ confirm: "DELETE" }));
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toEqual({
      ok: true,
      deleted: true,
      kind: "already_deleted",
    });
  });

  it("still reports success when clearing the already-inert cookie fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.signOut.mockRejectedValueOnce(new Error("signout failed"));
    const response = await POST(postRequest({ confirm: "DELETE" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, deleted: true });
    consoleError.mockRestore();
  });

  it("maps missing accounts, invalid DB input, and unexpected errors", async () => {
    mocks.deleteAccount.mockResolvedValueOnce({ kind: "not_found" });
    expect((await POST(postRequest({ confirm: "DELETE" }))).status).toBe(404);

    mocks.deleteAccount.mockRejectedValueOnce(new mocks.QueryInputError("bad"));
    expect((await POST(postRequest({ confirm: "DELETE" }))).status).toBe(400);

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.deleteAccount.mockRejectedValueOnce(new Error("db down"));
    const failed = await POST(postRequest({ confirm: "DELETE" }));
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ ok: false, error: "internal_error" });
    consoleError.mockRestore();
  });
});
