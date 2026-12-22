import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  getSiteActivity: vi.fn(),
  consumeRateLimit: vi.fn(),
}));

vi.mock("@/lib/admin-auth", () => ({ getAdminActor: mocks.getAdminActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@osquest/db")>();
  return {
    ...actual,
    getSiteActivity: mocks.getSiteActivity,
    consumeRateLimit: mocks.consumeRateLimit,
  };
});

import { GET } from "./route";

const ADMIN = {
  kind: "admin" as const,
  actor: { id: "22222222-2222-4222-8222-222222222222", githubId: "1", login: "curator" },
};

const ACTIVITY = {
  range: "weekly" as const,
  activeNow: 2,
  uniqueVisitors: 10,
  returningVisitors: 3,
  pageViews: 42,
  series: [
    { startsAt: "2026-12-15T00:00:00Z", pageViews: 6, uniqueVisitors: 2 },
    { startsAt: "2026-12-16T00:00:00Z", pageViews: 8, uniqueVisitors: 3 },
  ],
  generatedAt: "2026-12-21T12:00:00.000Z",
};

function request(url = "https://osquest.test/api/admin/activity?range=weekly"): Request {
  return new Request(url, { headers: { "x-forwarded-for": "203.0.113.5" } });
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  mocks.getDb.mockReturnValue({});
  mocks.getAdminActor.mockResolvedValue(ADMIN);
  mocks.getSiteActivity.mockResolvedValue(ACTIVITY);
  mocks.consumeRateLimit.mockResolvedValue({
    allowed: true,
    limit: 240,
    remaining: 239,
    retryAfterSeconds: 0,
  });
});

describe("GET /api/admin/activity", () => {
  it("returns 401/403 for signed-out and non-admin callers without querying", async () => {
    mocks.getAdminActor.mockResolvedValueOnce({ kind: "unauthenticated" });
    expect((await GET(request())).status).toBe(401);
    mocks.getAdminActor.mockResolvedValueOnce({ kind: "forbidden" });
    expect((await GET(request())).status).toBe(403);
    expect(mocks.getSiteActivity).not.toHaveBeenCalled();
  });

  it("returns the requested range with no-store headers", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.getSiteActivity).toHaveBeenCalledWith({}, { range: "weekly" });
    expect(await response.json()).toEqual({ ok: true, activity: ACTIVITY });
  });

  it("falls back to daily for unknown ranges", async () => {
    await GET(request("https://osquest.test/api/admin/activity?range=yearly"));
    expect(mocks.getSiteActivity).toHaveBeenCalledWith({}, { range: "daily" });
  });

  it("returns 429 when the admin read limit is exceeded", async () => {
    mocks.consumeRateLimit.mockResolvedValue({
      allowed: false,
      limit: 240,
      remaining: 0,
      retryAfterSeconds: 12,
    });
    const response = await GET(request());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("12");
    expect(mocks.getSiteActivity).not.toHaveBeenCalled();
  });
});
