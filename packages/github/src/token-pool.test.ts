import { describe, expect, it } from "vitest";
import { SearchLimiter } from "./search-limiter";
import { TokenPool } from "./token-pool";

const TOKENS = ["fake-token-a", "fake-token-b", "fake-token-c"] as const;

function clock(start = "2026-12-17T00:00:00Z") {
  let current = new Date(start).getTime();
  return {
    now: () => new Date(current),
    advance(ms: number) {
      current += ms;
    },
  };
}

describe("TokenPool", () => {
  it("spreads requests round-robin across tokens", () => {
    const time = clock();
    const pool = new TokenPool(TOKENS, { now: time.now });
    const used: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      const result = pool.acquire("core");
      expect(result.ok).toBe(true);
      if (result.ok) {
        used.push(result.lease.token);
      }
    }
    expect(used).toEqual([
      "fake-token-a",
      "fake-token-b",
      "fake-token-c",
      "fake-token-a",
      "fake-token-b",
      "fake-token-c",
      "fake-token-a",
    ]);
  });

  it("skips exhausted tokens and returns earliest reset when all are exhausted", () => {
    const time = clock();
    const pool = new TokenPool(TOKENS, { now: time.now });
    const resetAt = (offsetMs: number) => new Date(time.now().getTime() + offsetMs);

    // Token 1 is exhausted for 10 minutes; tokens 0 and 2 are still available.
    pool.markRateLimited(1, "core", resetAt(10 * 60_000));
    const first = pool.acquire("core");
    const second = pool.acquire("core");
    expect(first.ok && first.lease.tokenIndex).toBe(0);
    expect(second.ok && second.lease.tokenIndex).toBe(2);

    pool.markRateLimited(0, "core", resetAt(20 * 60_000));
    pool.markRateLimited(2, "core", resetAt(5 * 60_000));

    const exhausted = pool.acquire("core");
    expect(exhausted.ok).toBe(false);
    if (!exhausted.ok) {
      expect(exhausted.resource).toBe("core");
      expect(exhausted.resetAt.getTime()).toBe(resetAt(5 * 60_000).getTime());
    }
  });

  it("resets a token once its reset window has passed", () => {
    const time = clock();
    const pool = new TokenPool(["only-token"], { now: time.now });
    pool.update(0, "core", {
      limit: 5_000,
      remaining: 0,
      resetAt: new Date(time.now().getTime() + 1_000),
      fetchedAt: time.now(),
    });
    pool.update(0, "graphql", {
      limit: 5_000,
      remaining: 4_999,
      resetAt: new Date(time.now().getTime() + 60_000),
      fetchedAt: time.now(),
      cost: 7,
    });
    expect(pool.lastCost(0, "graphql")).toBe(7);
    expect(pool.acquire("core").ok).toBe(false);
    time.advance(1_000);
    const after = pool.acquire("core");
    expect(after.ok).toBe(true);
  });

  it("tracks resources independently and never exposes tokens in snapshots", () => {
    const time = clock();
    const pool = new TokenPool(TOKENS, { now: time.now });
    pool.markRateLimited(0, "search", new Date(time.now().getTime() + 60_000));
    expect(pool.acquire("search").ok && pool.acquire("search").ok).toBe(true);
    expect(pool.acquire("core").ok).toBe(true);
    const snapshot = pool.snapshot(0, "search");
    expect(snapshot).not.toBeNull();
    expect(JSON.stringify(snapshot)).not.toContain("fake-token");
    expect(Object.keys(snapshot ?? {})).not.toContain("token");
  });

  it("requires at least one token", () => {
    expect(() => new TokenPool([], { now: () => new Date() })).toThrow(/at least one token/);
  });
});

describe("SearchLimiter", () => {
  it("allows 30 requests per minute per token and then reports waitUntil", () => {
    const time = clock();
    const limiter = new SearchLimiter({ now: time.now });
    for (let i = 0; i < 30; i += 1) {
      expect(limiter.tryAcquire(0).allowed).toBe(true);
      time.advance(1_000);
    }
    const blocked = limiter.tryAcquire(0);
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.waitUntil.getTime()).toBe(new Date("2026-12-17T00:01:00Z").getTime());
    }
    // A different token has its own window.
    expect(limiter.tryAcquire(1).allowed).toBe(true);
  });

  it("frees slots after the window passes", () => {
    const time = clock();
    const limiter = new SearchLimiter({ now: time.now, limitPerWindow: 2, windowMs: 1_000 });
    expect(limiter.tryAcquire(0).allowed).toBe(true);
    expect(limiter.tryAcquire(0).allowed).toBe(true);
    expect(limiter.tryAcquire(0).allowed).toBe(false);
    time.advance(1_000);
    expect(limiter.tryAcquire(0).allowed).toBe(true);
    expect(limiter.usage(0)).toBe(1);
  });
});
