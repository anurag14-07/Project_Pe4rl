import { describe, expect, it } from "vitest";
import {
  CLAIM_RATE_LIMITS,
  checkClaimRateLimit,
  clientIpFromHeaders,
  FixedWindowRateLimiter,
} from "./rate-limit";

describe("FixedWindowRateLimiter", () => {
  it("allows up to the limit then denies with retryAfter until the window resets", () => {
    let now = 1_000_000;
    const limiter = new FixedWindowRateLimiter({ now: () => now });
    const rule = { limit: 2, windowMs: 60_000 };

    const first = limiter.check("k", rule);
    expect(first).toEqual({ allowed: true, limit: 2, remaining: 1, retryAfterSeconds: 0 });
    const second = limiter.check("k", rule);
    expect(second).toEqual({ allowed: true, limit: 2, remaining: 0, retryAfterSeconds: 0 });

    now += 10_500;
    const denied = limiter.check("k", rule);
    expect(denied).toEqual({ allowed: false, limit: 2, remaining: 0, retryAfterSeconds: 50 });

    // Repeated denied attempts do not extend the window.
    now += 49_000;
    expect(limiter.check("k", rule).allowed).toBe(false);

    now += 1_500;
    expect(limiter.check("k", rule)).toEqual({
      allowed: true,
      limit: 2,
      remaining: 1,
      retryAfterSeconds: 0,
    });
  });

  it("tracks keys independently and resets", () => {
    const limiter = new FixedWindowRateLimiter({ now: () => 0 });
    const rule = { limit: 1, windowMs: 1000 };
    expect(limiter.check("a", rule).allowed).toBe(true);
    expect(limiter.check("a", rule).allowed).toBe(false);
    expect(limiter.check("b", rule).allowed).toBe(true);
    expect(limiter.size).toBe(2);
    limiter.reset();
    expect(limiter.size).toBe(0);
    expect(limiter.check("a", rule).allowed).toBe(true);
  });

  it("bounds memory by evicting expired or oldest entries at maxKeys", () => {
    let now = 0;
    const limiter = new FixedWindowRateLimiter({ now: () => now, maxKeys: 2 });
    const rule = { limit: 5, windowMs: 100 };

    limiter.check("a", rule);
    limiter.check("b", rule);
    limiter.check("c", rule);
    expect(limiter.size).toBe(2);

    now = 100;
    limiter.check("fresh", rule);
    limiter.check("fresh2", rule);
    expect(limiter.size).toBe(2);
  });
});

describe("checkClaimRateLimit", () => {
  it("enforces per-IP first and then per-user limits for start", () => {
    const now = 0;
    const limiter = new FixedWindowRateLimiter({ now: () => now });
    const ip = "203.0.113.5";

    for (let attempt = 0; attempt < CLAIM_RATE_LIMITS.startPerIp.limit; attempt += 1) {
      // Each iteration uses a distinct user id so only the IP counter accumulates.
      const decision = checkClaimRateLimit({
        limiter,
        action: "start",
        userId: `user-${attempt}`,
        ip,
      });
      expect(decision.allowed).toBe(true);
    }
    const ipDenied = checkClaimRateLimit({
      limiter,
      action: "start",
      userId: "another-user",
      ip,
    });
    expect(ipDenied).toEqual({
      allowed: false,
      retryAfterSeconds: 60,
      scope: "ip",
    });

    // A different IP can still use the same user until the per-user cap hits.
    for (let attempt = 0; attempt < CLAIM_RATE_LIMITS.startPerUser.limit; attempt += 1) {
      const decision = checkClaimRateLimit({
        limiter,
        action: "start",
        userId: "solo-user",
        ip: `198.51.100.${attempt}`,
      });
      expect(decision.allowed).toBe(true);
    }
    const userDenied = checkClaimRateLimit({
      limiter,
      action: "start",
      userId: "solo-user",
      ip: "198.51.100.200",
    });
    expect(userDenied).toEqual({ allowed: false, retryAfterSeconds: 60, scope: "user" });
  });

  it("uses separate buckets for abandon", () => {
    const limiter = new FixedWindowRateLimiter({ now: () => 0 });
    for (let attempt = 0; attempt < CLAIM_RATE_LIMITS.startPerUser.limit; attempt += 1) {
      checkClaimRateLimit({ limiter, action: "start", userId: "u", ip: `ip-${attempt}` });
    }
    expect(checkClaimRateLimit({ limiter, action: "start", userId: "u", ip: "x" }).allowed).toBe(
      false,
    );
    expect(checkClaimRateLimit({ limiter, action: "abandon", userId: "u", ip: "x" }).allowed).toBe(
      true,
    );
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
