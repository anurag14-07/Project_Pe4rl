import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import { consumeRateLimit, QueryInputError } from "./queries";
import { openTestDatabase, resetTestData } from "./test-support/database";

let handle: DatabaseHandle;

beforeAll(() => {
  handle = openTestDatabase();
});

beforeEach(async () => {
  await resetTestData(handle);
});

afterAll(async () => {
  await handle.close();
});

const T0 = new Date("2026-12-20T12:00:00.000Z");

describe("Postgres-backed rate limits", () => {
  it("allows up to the limit, denies over-limit hits and resets after the window", async () => {
    const input = { bucketKey: "ip:test:1.2.3.4", limit: 3, windowSeconds: 60 };

    for (let hit = 1; hit <= 3; hit += 1) {
      const result = await consumeRateLimit(handle.db, { ...input, now: T0 });
      expect(result).toEqual({
        allowed: true,
        limit: 3,
        remaining: 3 - hit,
        retryAfterSeconds: 0,
      });
    }

    const denied = await consumeRateLimit(handle.db, { ...input, now: T0 });
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
    expect(denied.retryAfterSeconds).toBe(60);

    // A later denied hit does not extend the window past T0 + windowSeconds.
    const laterDenied = await consumeRateLimit(handle.db, {
      ...input,
      now: new Date(T0.getTime() + 20_000),
    });
    expect(laterDenied.allowed).toBe(false);
    expect(laterDenied.retryAfterSeconds).toBe(40);

    const reset = await consumeRateLimit(handle.db, {
      ...input,
      now: new Date(T0.getTime() + 60_000),
    });
    expect(reset).toEqual({
      allowed: true,
      limit: 3,
      remaining: 2,
      retryAfterSeconds: 0,
    });

    const rows = await handle.db.execute<{
      bucket_key: string;
      window_started_at: Date | string;
      hit_count: number;
    }>(sql`SELECT bucket_key, window_started_at, hit_count FROM rate_limit_buckets`);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.bucket_key).toBe("ip:test:1.2.3.4");
    expect(rows.rows[0]?.hit_count).toBe(1);
  });

  it("serializes concurrent hits through the atomic upsert", async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        consumeRateLimit(handle.db, {
          bucketKey: "user:concurrent:start",
          limit: 4,
          windowSeconds: 60,
          now: T0,
        }),
      ),
    );
    expect(results.filter((result) => result.allowed)).toHaveLength(4);
    expect(results.filter((result) => !result.allowed)).toHaveLength(6);

    const total = await handle.db.execute<{ hit_count: number }>(
      sql`SELECT hit_count FROM rate_limit_buckets WHERE bucket_key = 'user:concurrent:start'`,
    );
    expect(total.rows[0]?.hit_count).toBe(10);
  });

  it("keeps independent buckets separate", async () => {
    await consumeRateLimit(handle.db, {
      bucketKey: "user:a:export",
      limit: 1,
      windowSeconds: 60,
      now: T0,
    });
    const a = await consumeRateLimit(handle.db, {
      bucketKey: "user:a:export",
      limit: 1,
      windowSeconds: 60,
      now: T0,
    });
    const b = await consumeRateLimit(handle.db, {
      bucketKey: "user:b:export",
      limit: 1,
      windowSeconds: 60,
      now: T0,
    });
    expect(a.allowed).toBe(false);
    expect(b.allowed).toBe(true);
  });

  it("rejects malformed input before touching the database", async () => {
    await expect(
      consumeRateLimit(handle.db, {
        bucketKey: "bad key with spaces",
        limit: 1,
        windowSeconds: 60,
      }),
    ).rejects.toBeInstanceOf(QueryInputError);
    await expect(
      consumeRateLimit(handle.db, {
        bucketKey: "ok",
        limit: 0,
        windowSeconds: 60,
      }),
    ).rejects.toBeInstanceOf(QueryInputError);
    await expect(
      consumeRateLimit(handle.db, {
        bucketKey: "ok",
        limit: 1,
        windowSeconds: 86_401,
      }),
    ).rejects.toBeInstanceOf(QueryInputError);
    const rows = await handle.db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM rate_limit_buckets`,
    );
    expect(rows.rows[0]?.n).toBe(0);
  });
});
