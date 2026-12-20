import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({ db: {} })),
  deleteAccount: vi.fn(),
  signOut: vi.fn(),
  consumeRateLimit: vi.fn(),
  headers: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  QueryInputError: class QueryInputError extends Error {},
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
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

import { deleteAccountAction } from "./actions";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-20T12:00:00.000Z");

async function runAction(form: FormData): Promise<string> {
  try {
    await deleteAccountAction(form);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT:")) {
      return error.message.slice("NEXT_REDIRECT:".length);
    }
    throw error;
  }
  throw new Error("expected redirect");
}

function form(confirm?: string): FormData {
  const data = new FormData();
  if (confirm !== undefined) data.set("confirm", confirm);
  return data;
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  mocks.getDb.mockReturnValue({ db: {} });
  mocks.headers.mockResolvedValue(new Headers({ "x-forwarded-for": "203.0.113.5" }));
  mocks.redirect.mockImplementation((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  });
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

describe("deleteAccountAction", () => {
  it("redirects signed-out and banned callers without touching the database", async () => {
    mocks.getClaimActor.mockResolvedValueOnce({ kind: "unauthenticated" });
    expect(await runAction(form("DELETE"))).toBe("/login?callbackUrl=%2Fsettings%2Faccount");

    mocks.getClaimActor.mockResolvedValueOnce({ kind: "banned" });
    expect(await runAction(form("DELETE"))).toBe("/settings/account?error=banned");
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });

  it("requires the literal DELETE confirmation before rate limiting or deletion", async () => {
    expect(await runAction(form())).toBe("/settings/account?error=confirm");
    expect(await runAction(form("delete"))).toBe("/settings/account?error=confirm");
    expect(await runAction(form(" DELETE "))).toBe("/settings/account?error=confirm");
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });

  it("returns a rate-limited redirect when the bucket is full", async () => {
    mocks.consumeRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 3,
      remaining: 0,
      retryAfterSeconds: 600,
    });
    expect(await runAction(form("DELETE"))).toBe("/settings/account?error=rate_limited");
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });

  it("deletes, signs out, and redirects home with a status flag", async () => {
    expect(await runAction(form("DELETE"))).toBe("/?account=deleted");
    expect(mocks.deleteAccount).toHaveBeenCalledWith(
      { db: {} },
      { userId: USER_ID, now: expect.any(Date) },
    );
    expect(mocks.signOut).toHaveBeenCalledWith({ redirect: false });
  });

  it("ignores sign-out failures after deletion succeeds", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.signOut.mockRejectedValueOnce(new Error("cookie failed"));
    expect(await runAction(form("DELETE"))).toBe("/?account=deleted");
    consoleError.mockRestore();
  });

  it("maps missing accounts and database failures to stable error codes", async () => {
    mocks.deleteAccount.mockResolvedValueOnce({ kind: "not_found" });
    expect(await runAction(form("DELETE"))).toBe("/settings/account?error=not_found");

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.deleteAccount.mockRejectedValueOnce(new Error("db down"));
    expect(await runAction(form("DELETE"))).toBe("/settings/account?error=internal_error");
    expect(mocks.signOut).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
