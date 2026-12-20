import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ consumeRateLimit: vi.fn() }));

vi.mock("@osquest/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@osquest/db")>();
  return { ...actual, consumeRateLimit: mocks.consumeRateLimit };
});

import { RATE_LIMITS } from "@osquest/db";
import {
  checkAccountRateLimit,
  checkClaimRateLimit,
  checkNotificationRateLimit,
  checkRevalidateRateLimit,
  checkSubmissionRateLimit,
  clientIpFromHeaders,
  consumeWebRateLimits,
  hashedBucketKey,
} from "./rate-limit";

const now = new Date("2026-12-20T12:00:00.000Z");

beforeEach(() => {
  mocks.consumeRateLimit.mockReset();
  mocks.consumeRateLimit.mockResolvedValue({
    allowed: true,
    limit: 1,
    remaining: 0,
    retryAfterSeconds: 0,
  });
});

describe("hashedBucketKey", () => {
  it("derives a bounded deterministic key without exposing the identifier", () => {
    const key = hashedBucketKey("claim-start-ip", "203.0.113.5");
    expect(key).toMatch(/^claim-start-ip:[0-9a-f]{32}$/);
    expect(key).toBe(hashedBucketKey("claim-start-ip", "203.0.113.5"));
    expect(key).not.toContain("203.0.113.5");
    expect(hashedBucketKey("claim-start-ip", "203.0.113.6")).not.toBe(key);
    expect(hashedBucketKey("claim-start-ip", "[2001:db8::1]").length).toBeLessThanOrEqual(200);
  });
});

describe("consumeWebRateLimits", () => {
  it("checks buckets in order and stops at the first denial with its scope", async () => {
    mocks.consumeRateLimit
      .mockResolvedValueOnce({ allowed: true, limit: 30, remaining: 29, retryAfterSeconds: 0 })
      .mockResolvedValueOnce({ allowed: false, limit: 10, remaining: 0, retryAfterSeconds: 42 });

    const decision = await consumeWebRateLimits(
      {} as never,
      [
        {
          scope: "claim-start-ip",
          identifier: "203.0.113.5",
          policy: RATE_LIMITS.claimStartPerIp,
        },
        {
          scope: "claim-start-user",
          identifier: "11111111-1111-4111-8111-111111111111",
          policy: RATE_LIMITS.claimStartPerUser,
        },
        {
          scope: "never-checked",
          identifier: "ignored",
          policy: RATE_LIMITS.claimStartPerUser,
        },
      ],
      { now },
    );

    expect(decision).toEqual({ allowed: false, retryAfterSeconds: 42, scope: "claim-start-user" });
    expect(mocks.consumeRateLimit).toHaveBeenCalledTimes(2);
    expect(mocks.consumeRateLimit).toHaveBeenNthCalledWith(
      1,
      {},
      {
        bucketKey: hashedBucketKey("claim-start-ip", "203.0.113.5"),
        limit: RATE_LIMITS.claimStartPerIp.limit,
        windowSeconds: RATE_LIMITS.claimStartPerIp.windowSeconds,
        now,
      },
    );
    expect(mocks.consumeRateLimit).toHaveBeenNthCalledWith(
      2,
      {},
      {
        bucketKey: hashedBucketKey("claim-start-user", "11111111-1111-4111-8111-111111111111"),
        limit: RATE_LIMITS.claimStartPerUser.limit,
        windowSeconds: RATE_LIMITS.claimStartPerUser.windowSeconds,
        now,
      },
    );
  });
});

describe("endpoint policies", () => {
  it("checks IP then user for authenticated claim start and only IP when signed out", async () => {
    await checkClaimRateLimit({} as never, {
      action: "start",
      userId: "user-1",
      ip: "203.0.113.5",
    });
    expect(mocks.consumeRateLimit).toHaveBeenCalledTimes(2);
    expect(
      mocks.consumeRateLimit.mock.calls.map((call) => call[1].bucketKey.split(":")[0]),
    ).toEqual(["claim-start-ip", "claim-start-user"]);

    mocks.consumeRateLimit.mockClear();
    await checkClaimRateLimit({} as never, { action: "start", userId: null, ip: "203.0.113.5" });
    expect(mocks.consumeRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.consumeRateLimit).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        bucketKey: hashedBucketKey("claim-start-ip", "203.0.113.5"),
        limit: RATE_LIMITS.claimStartPerIp.limit,
      }),
    );
  });

  it("uses separate abandon policies and scoped buckets", async () => {
    await checkClaimRateLimit({} as never, {
      action: "abandon",
      userId: "user-1",
      ip: "203.0.113.5",
    });
    expect(mocks.consumeRateLimit.mock.calls[0]?.[1]).toMatchObject({
      limit: RATE_LIMITS.claimAbandonPerIp.limit,
      windowSeconds: RATE_LIMITS.claimAbandonPerIp.windowSeconds,
    });
    expect(mocks.consumeRateLimit.mock.calls[1]?.[1]).toMatchObject({
      limit: RATE_LIMITS.claimAbandonPerUser.limit,
      windowSeconds: RATE_LIMITS.claimAbandonPerUser.windowSeconds,
    });
  });

  it("applies submission, notification, account and revalidate buckets", async () => {
    await checkSubmissionRateLimit({} as never, { userId: "u", ip: "i" });
    expect(mocks.consumeRateLimit).toHaveBeenCalledTimes(2);

    mocks.consumeRateLimit.mockClear();
    await checkNotificationRateLimit({} as never, { action: "read", userId: "u" });
    expect(mocks.consumeRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.consumeRateLimit.mock.calls[0]?.[1]).toMatchObject({
      limit: RATE_LIMITS.notificationReadPerUser.limit,
    });

    mocks.consumeRateLimit.mockClear();
    await checkNotificationRateLimit({} as never, { action: "write", userId: "u", ip: "i" });
    expect(mocks.consumeRateLimit).toHaveBeenCalledTimes(2);

    mocks.consumeRateLimit.mockClear();
    await checkAccountRateLimit({} as never, { action: "delete", userId: "u", ip: "i" });
    expect(mocks.consumeRateLimit.mock.calls.map((call) => call[1].limit)).toEqual([
      RATE_LIMITS.accountDeletePerIp.limit,
      RATE_LIMITS.accountDeletePerUser.limit,
    ]);

    mocks.consumeRateLimit.mockClear();
    await checkRevalidateRateLimit({} as never, { ip: "i" });
    expect(mocks.consumeRateLimit.mock.calls[0]?.[1]).toMatchObject({
      limit: RATE_LIMITS.revalidatePerIp.limit,
    });
  });
});

describe("clientIpFromHeaders", () => {
  it("uses the first x-forwarded-for entry, then x-real-ip, then unknown", () => {
    expect(
      clientIpFromHeaders(
        new Headers({ "x-forwarded-for": " 203.0.113.9, 10.0.0.1 ", "x-real-ip": "198.51.100.1" }),
      ),
    ).toBe("203.0.113.9");
    expect(clientIpFromHeaders(new Headers({ "x-real-ip": "198.51.100.1" }))).toBe("198.51.100.1");
    expect(clientIpFromHeaders(new Headers())).toBe("unknown");
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": "   " }))).toBe("unknown");
  });
});
