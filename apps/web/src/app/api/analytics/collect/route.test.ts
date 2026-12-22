import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadWebEnv: vi.fn(),
  getDb: vi.fn(() => ({})),
  recordPageView: vi.fn(),
  consumeRateLimit: vi.fn(),
}));

vi.mock("@osquest/config", () => ({ loadWebEnv: mocks.loadWebEnv }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@osquest/db")>();
  return {
    ...actual,
    recordPageView: mocks.recordPageView,
    consumeRateLimit: mocks.consumeRateLimit,
  };
});

import { POST } from "./route";

function request(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://osquest.test/api/analytics/collect", {
    method: "POST",
    headers: {
      origin: "https://osquest.test",
      host: "osquest.test",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.5",
      "user-agent": "Browser/1.0",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  mocks.loadWebEnv.mockReturnValue({
    SITE_URL: "https://osquest.test",
    AUTH_SECRET: "test-secret-value-at-least-32-characters",
  });
  mocks.getDb.mockReturnValue({});
  mocks.recordPageView.mockResolvedValue(undefined);
  mocks.consumeRateLimit.mockResolvedValue({
    allowed: true,
    limit: 120,
    remaining: 119,
    retryAfterSeconds: 0,
  });
});

describe("POST /api/analytics/collect", () => {
  it("blocks cross-site requests", async () => {
    const response = await POST(request({ path: "/projects" }, { origin: "https://evil.test" }));
    expect(response.status).toBe(403);
    expect(mocks.recordPageView).not.toHaveBeenCalled();
  });

  it("respects Do Not Track without writing or rate-limiting", async () => {
    const response = await POST(request({ path: "/projects" }, { dnt: "1" }));
    expect(response.status).toBe(204);
    expect(mocks.recordPageView).not.toHaveBeenCalled();
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
  });

  it("rejects invalid paths before storing anything", async () => {
    const response = await POST(request({ path: "https://evil.test/" }));
    expect(response.status).toBe(400);
    expect(mocks.recordPageView).not.toHaveBeenCalled();
  });

  it("stores only the path and an HMAC visitor key", async () => {
    const response = await POST(request({ path: "/projects" }));
    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.recordPageView).toHaveBeenCalledTimes(1);
    const [db, input] = mocks.recordPageView.mock.calls[0] as [
      unknown,
      { path: string; visitorHash: string },
    ];
    expect(db).toEqual({});
    expect(input.path).toBe("/projects");
    expect(input.visitorHash).toMatch(/^[0-9a-f]{64}$/);
    expect(input.visitorHash).not.toContain("203.0.113.5");
    expect(input.visitorHash).not.toContain("Browser");
  });

  it("returns 429 when the IP rate limit is exceeded", async () => {
    mocks.consumeRateLimit.mockResolvedValue({
      allowed: false,
      limit: 120,
      remaining: 0,
      retryAfterSeconds: 30,
    });
    const response = await POST(request({ path: "/projects" }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(mocks.recordPageView).not.toHaveBeenCalled();
  });
});
