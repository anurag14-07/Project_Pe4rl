import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import { getSiteActivity, QueryInputError, recordPageView } from "./queries";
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

function visitor(seed: string): string {
  return seed.repeat(64).slice(0, 64);
}

const NOW = new Date("2026-12-21T12:30:00.000Z");
const VISITOR_A = visitor("a");
const VISITOR_B = visitor("b");
const VISITOR_C = visitor("c");
const VISITOR_D = visitor("d");
const VISITOR_E = visitor("e");

async function seedViews(): Promise<void> {
  const views: readonly [string, Date][] = [
    [VISITOR_A, new Date("2026-12-20T14:05:00.000Z")],
    [VISITOR_A, new Date("2026-12-21T11:10:00.000Z")],
    [VISITOR_A, new Date("2026-12-21T12:10:00.000Z")],
    [VISITOR_B, new Date("2026-12-21T12:26:00.000Z")],
    [VISITOR_C, new Date("2026-12-20T18:00:00.000Z")],
    [VISITOR_C, new Date("2026-12-21T12:27:00.000Z")],
    [VISITOR_D, new Date("2026-12-20T12:00:00.000Z")],
    [VISITOR_E, new Date("2026-11-05T08:00:00.000Z")],
  ];
  for (const [visitorHash, now] of views) {
    await recordPageView(handle.db, { path: "/projects", visitorHash, now });
  }
}

describe("first-party analytics queries", () => {
  it("validates path and visitor hash at the query boundary", async () => {
    await expect(
      recordPageView(handle.db, { path: "https://evil.example/", visitorHash: VISITOR_A }),
    ).rejects.toBeInstanceOf(QueryInputError);
    await expect(
      recordPageView(handle.db, { path: "//evil.example/", visitorHash: VISITOR_A }),
    ).rejects.toBeInstanceOf(QueryInputError);
    await expect(
      recordPageView(handle.db, { path: "/projects", visitorHash: "not-a-hash" }),
    ).rejects.toBeInstanceOf(QueryInputError);
    await expect(
      recordPageView(handle.db, {
        path: "/projects",
        visitorHash: VISITOR_A.toUpperCase(),
      }),
    ).rejects.toBeInstanceOf(QueryInputError);
  });

  it("summarizes the daily range with 24 hourly buckets and five-minute active users", async () => {
    await seedViews();
    const summary = await getSiteActivity(handle.db, { range: "daily", now: NOW });

    expect(summary.range).toBe("daily");
    expect(summary.pageViews).toBe(6);
    expect(summary.uniqueVisitors).toBe(3);
    expect(summary.returningVisitors).toBe(2);
    expect(summary.activeNow).toBe(2);
    expect(summary.generatedAt).toBe(NOW.toISOString());
    expect(summary.series).toHaveLength(24);
    expect(summary.series[0]?.startsAt).toBe("2026-12-20T13:00:00Z");
    expect(summary.series.at(-1)?.startsAt).toBe("2026-12-21T12:00:00Z");
    expect(summary.series.reduce((sum, bucket) => sum + bucket.pageViews, 0)).toBe(6);
    expect(summary.series.find((bucket) => bucket.startsAt === "2026-12-21T12:00:00Z")).toEqual({
      startsAt: "2026-12-21T12:00:00Z",
      pageViews: 3,
      uniqueVisitors: 3,
    });
  });

  it("summarizes weekly and monthly ranges with daily buckets", async () => {
    await seedViews();

    const weekly = await getSiteActivity(handle.db, { range: "weekly", now: NOW });
    expect(weekly.pageViews).toBe(7);
    expect(weekly.uniqueVisitors).toBe(4);
    expect(weekly.returningVisitors).toBe(2);
    expect(weekly.series).toHaveLength(7);
    expect(weekly.series[0]?.startsAt).toBe("2026-12-15T00:00:00Z");
    expect(weekly.series.at(-1)?.startsAt).toBe("2026-12-21T00:00:00Z");

    const monthly = await getSiteActivity(handle.db, { range: "monthly", now: NOW });
    expect(monthly.pageViews).toBe(7);
    expect(monthly.uniqueVisitors).toBe(4);
    expect(monthly.returningVisitors).toBe(2);
    expect(monthly.series).toHaveLength(30);
    expect(monthly.series[0]?.startsAt).toBe("2026-11-22T00:00:00Z");
  });

  it("returns all-time monthly buckets and an empty-month fallback", async () => {
    const empty = await getSiteActivity(handle.db, { range: "all", now: NOW });
    expect(empty.pageViews).toBe(0);
    expect(empty.uniqueVisitors).toBe(0);
    expect(empty.series).toEqual([
      { startsAt: "2026-12-01T00:00:00Z", pageViews: 0, uniqueVisitors: 0 },
    ]);

    await seedViews();
    const all = await getSiteActivity(handle.db, { range: "all", now: NOW });
    expect(all.pageViews).toBe(8);
    expect(all.uniqueVisitors).toBe(5);
    expect(all.returningVisitors).toBe(2);
    expect(all.series).toEqual([
      { startsAt: "2026-11-01T00:00:00Z", pageViews: 1, uniqueVisitors: 1 },
      { startsAt: "2026-12-01T00:00:00Z", pageViews: 7, uniqueVisitors: 4 },
    ]);
  });

  it("rejects unknown ranges rather than silently widening the query", async () => {
    await expect(
      getSiteActivity(handle.db, { range: "yearly" as never, now: NOW }),
    ).rejects.toBeInstanceOf(QueryInputError);
  });
});
