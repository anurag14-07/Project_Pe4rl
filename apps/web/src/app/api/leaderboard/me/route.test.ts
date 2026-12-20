import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  getLeaderboardPosition: vi.fn(),
  getLeaderboard: vi.fn(),
  listLeaderboardLanguages: vi.fn(),
}));

vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({
  InvalidCursorError: class InvalidCursorError extends Error {},
  getLeaderboard: mocks.getLeaderboard,
  getLeaderboardPosition: mocks.getLeaderboardPosition,
  listLeaderboardLanguages: mocks.listLeaderboardLanguages,
}));

import { GET } from "./route";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const POSITION = { rank: "4", totalPoints: "900", login: "octocat", reachedAt: null };
const PAGE = {
  items: [
    {
      userId: USER_ID,
      login: "octocat",
      avatarUrl: null,
      rank: "4",
      totalPoints: "900",
      eventCount: "3",
      reachedAt: null,
    },
  ],
  nextCursor: null,
};

function request(query = ""): Request {
  return new Request(`https://osquest.test/api/leaderboard/me${query}`, { method: "GET" });
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  mocks.getDb.mockReturnValue({});
  mocks.getClaimActor.mockResolvedValue({
    kind: "authenticated",
    actor: { id: USER_ID, login: "octocat", githubId: "583231" },
  });
  mocks.getLeaderboardPosition.mockResolvedValue(POSITION);
  mocks.getLeaderboard.mockResolvedValue(PAGE);
  mocks.listLeaderboardLanguages.mockResolvedValue([{ language: "TypeScript", userCount: "2" }]);
});

describe("GET /api/leaderboard/me", () => {
  it("returns 401 for signed-out visitors without touching the leaderboard", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "unauthenticated" });
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: false, error: "unauthenticated" });
    expect(mocks.getLeaderboardPosition).not.toHaveBeenCalled();
  });

  it("returns 403 for banned accounts", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "banned" });
    const response = await GET(request());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ ok: false, error: "banned" });
  });

  it("returns the absolute rank and a keyset page starting at the user", async () => {
    const response = await GET(request("?period=all_time"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, position: POSITION, page: PAGE });
    expect(mocks.getLeaderboardPosition).toHaveBeenCalledWith(expect.anything(), {
      period: "all_time",
      userId: USER_ID,
    });
    expect(mocks.getLeaderboard).toHaveBeenCalledWith(expect.anything(), {
      period: "all_time",
      startAtUserId: USER_ID,
      limit: 20,
    });
  });

  it("normalizes monthly params and rejects mixed params like the page", async () => {
    await GET(request("?period=monthly&month=2026-12&language=Rust"));
    expect(mocks.getLeaderboardPosition).toHaveBeenCalledWith(expect.anything(), {
      period: "monthly",
      month: "2026-12",
      userId: USER_ID,
    });
    expect(mocks.getLeaderboard).toHaveBeenCalledWith(expect.anything(), {
      period: "monthly",
      month: "2026-12",
      startAtUserId: USER_ID,
      limit: 20,
    });
  });

  it("falls back to the first language when period=language has none selected", async () => {
    await GET(request("?period=language"));
    expect(mocks.getLeaderboardPosition).toHaveBeenCalledWith(expect.anything(), {
      period: "language",
      language: "TypeScript",
      userId: USER_ID,
    });
    expect(mocks.getLeaderboard).toHaveBeenCalledWith(expect.anything(), {
      period: "language",
      language: "TypeScript",
      startAtUserId: USER_ID,
      limit: 20,
    });
  });

  it("returns an empty result when there are no language boards", async () => {
    mocks.listLeaderboardLanguages.mockResolvedValue([]);
    const response = await GET(request("?period=language"));
    expect(await response.json()).toEqual({
      ok: true,
      position: null,
      page: { items: [], nextCursor: null },
    });
    expect(mocks.getLeaderboardPosition).not.toHaveBeenCalled();
    expect(mocks.getLeaderboard).not.toHaveBeenCalled();
  });

  it("returns a null position when the user is not ranked on this board", async () => {
    mocks.getLeaderboardPosition.mockResolvedValue(null);
    const response = await GET(request("?period=monthly"));
    expect(await response.json()).toEqual({
      ok: true,
      position: null,
      page: { items: [], nextCursor: null },
    });
    expect(mocks.getLeaderboard).not.toHaveBeenCalled();
  });

  it("returns 400 on an invalid cursor error and 500 on unexpected errors", async () => {
    const invalid = new Error("bad cursor");
    invalid.name = "InvalidCursorError";
    mocks.getLeaderboardPosition.mockRejectedValueOnce(invalid);
    const bad = await GET(request());
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ ok: false, error: "invalid_cursor" });

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getLeaderboardPosition.mockRejectedValueOnce(new Error("boom"));
    const failed = await GET(request());
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ ok: false, error: "internal_error" });
    consoleError.mockRestore();
  });
});
