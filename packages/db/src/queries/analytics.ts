import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { analyticsPageViews } from "../schema";
import { parseInput } from "./cursor";

export const ANALYTICS_RANGES = ["daily", "weekly", "monthly", "all"] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

const analyticsRangeSchema = z.enum(ANALYTICS_RANGES);
const analyticsVisitorHashSchema = z.string().regex(/^[0-9a-f]{64}$/, "invalid visitor hash");

const recordPageViewSchema = z
  .object({
    path: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine((value) => value.startsWith("/") && !value.startsWith("//"), "invalid path"),
    visitorHash: analyticsVisitorHashSchema,
    now: z.date().optional(),
  })
  .strict();
export type RecordPageViewInput = z.input<typeof recordPageViewSchema>;

const getSiteActivitySchema = z
  .object({
    range: analyticsRangeSchema.default("daily"),
    now: z.date().optional(),
  })
  .strict();
export type GetSiteActivityInput = z.input<typeof getSiteActivitySchema>;

export interface AnalyticsBucket {
  readonly startsAt: string;
  readonly pageViews: number;
  readonly uniqueVisitors: number;
}

export interface SiteActivitySummary {
  readonly range: AnalyticsRange;
  readonly activeNow: number;
  readonly uniqueVisitors: number;
  readonly returningVisitors: number;
  readonly pageViews: number;
  readonly series: readonly AnalyticsBucket[];
  readonly generatedAt: string;
}

interface RangeConfig {
  readonly start: Date | null;
  readonly unit: "hour" | "day" | "month";
  readonly starts: readonly Date[];
}

function floorToUtc(value: Date, unit: "hour" | "day" | "month"): Date {
  const year = value.getUTCFullYear();
  const month = value.getUTCMonth();
  const day = value.getUTCDate();
  if (unit === "hour") return new Date(Date.UTC(year, month, day, value.getUTCHours()));
  if (unit === "day") return new Date(Date.UTC(year, month, day));
  return new Date(Date.UTC(year, month, 1));
}

function shiftBucket(start: Date, unit: "hour" | "day" | "month", amount: number): Date {
  if (unit === "hour") return new Date(start.getTime() + amount * 60 * 60 * 1000);
  if (unit === "day") return new Date(start.getTime() + amount * 24 * 60 * 60 * 1000);
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + amount, 1));
}

function resolveRange(range: AnalyticsRange, now: Date): RangeConfig {
  if (range === "all") return { start: null, unit: "month", starts: [] };
  const unit = range === "daily" ? "hour" : "day";
  const count = range === "daily" ? 24 : range === "weekly" ? 7 : 30;
  const currentBucket = floorToUtc(now, unit);
  const start = shiftBucket(currentBucket, unit, -(count - 1));
  const starts = Array.from({ length: count }, (_, index) => shiftBucket(start, unit, index));
  return { start, unit, starts };
}

function bucketExpression(unit: "hour" | "day" | "month") {
  if (unit === "hour") {
    return sql.raw(
      `to_char(date_trunc('hour', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:00:00"Z"')`,
    );
  }
  if (unit === "day") {
    return sql.raw(
      `to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"00:00:00"Z"')`,
    );
  }
  return sql.raw(
    `to_char(date_trunc('month', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-01"T"00:00:00"Z"')`,
  );
}

function bucketKey(startsAt: Date, unit: "hour" | "day" | "month"): string {
  const iso = startsAt.toISOString();
  if (unit === "hour") return `${iso.slice(0, 13)}:00:00Z`;
  if (unit === "day") return `${iso.slice(0, 10)}T00:00:00Z`;
  return `${iso.slice(0, 7)}-01T00:00:00Z`;
}

function toCount(value: unknown): number {
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? Math.trunc(count) : 0;
}

/** Appends one idempotent page-view row with a pseudonymous visitor hash. */
export async function recordPageView(db: Database, input: RecordPageViewInput): Promise<void> {
  const parsed = parseInput(recordPageViewSchema, input);
  await db.insert(analyticsPageViews).values({
    path: parsed.path,
    visitorHash: parsed.visitorHash,
    ...(parsed.now !== undefined ? { createdAt: parsed.now } : {}),
  });
}

/**
 * Returns the Site activity summary for an admin dashboard range. Ranges:
 * daily = last 24 hours (hourly buckets), weekly = last 7 days (daily),
 * monthly = last 30 days (daily), all = every stored view (monthly buckets).
 * "Returning" counts visitors with views on 2+ distinct UTC days in the range,
 * and "Active now" counts distinct visitors in the last 5 minutes.
 */
export async function getSiteActivity(
  db: Database,
  input: GetSiteActivityInput,
): Promise<SiteActivitySummary> {
  const parsed = parseInput(getSiteActivitySchema, input);
  const now = parsed.now ?? new Date();
  const config = resolveRange(parsed.range, now);
  const rangeWhere = config.start === null ? sql`` : sql`WHERE created_at >= ${config.start}`;
  const fiveMinutesAgo = new Date(now.getTime() - 5 * 60 * 1000);

  const [totalsResult, returningResult, activeResult, seriesResult] = await Promise.all([
    db.execute<{ page_views: number; unique_visitors: number }>(sql`
      SELECT count(*)::int AS page_views,
             count(DISTINCT visitor_hash)::int AS unique_visitors
      FROM analytics_page_views
      ${rangeWhere}
    `),
    db.execute<{ returning_visitors: number }>(sql`
      SELECT count(*)::int AS returning_visitors
      FROM (
        SELECT visitor_hash
        FROM analytics_page_views
        ${rangeWhere}
        GROUP BY visitor_hash
        HAVING count(DISTINCT (created_at AT TIME ZONE 'UTC')::date) >= 2
      ) returning_visitors
    `),
    db.execute<{ active_now: number }>(sql`
      SELECT count(DISTINCT visitor_hash)::int AS active_now
      FROM analytics_page_views
      WHERE created_at >= ${fiveMinutesAgo}
    `),
    db.execute<{ bucket: string; page_views: number; unique_visitors: number }>(sql`
      SELECT ${bucketExpression(config.unit)} AS bucket,
             count(*)::int AS page_views,
             count(DISTINCT visitor_hash)::int AS unique_visitors
      FROM analytics_page_views
      ${rangeWhere}
      GROUP BY 1
      ORDER BY 1
    `),
  ]);

  const totals = totalsResult.rows[0];
  const returning = returningResult.rows[0];
  const active = activeResult.rows[0];
  const byBucket = new Map(
    seriesResult.rows.map((row) => [
      row.bucket,
      {
        pageViews: toCount(row.page_views),
        uniqueVisitors: toCount(row.unique_visitors),
      },
    ]),
  );

  let series: AnalyticsBucket[];
  if (config.start !== null) {
    series = config.starts.map((startsAt) => {
      const row = byBucket.get(bucketKey(startsAt, config.unit));
      return {
        startsAt: bucketKey(startsAt, config.unit),
        pageViews: row?.pageViews ?? 0,
        uniqueVisitors: row?.uniqueVisitors ?? 0,
      };
    });
  } else {
    series = seriesResult.rows.map((row) => ({
      startsAt: row.bucket,
      pageViews: toCount(row.page_views),
      uniqueVisitors: toCount(row.unique_visitors),
    }));
    if (series.length === 0) {
      series = [
        {
          startsAt: `${now.toISOString().slice(0, 7)}-01T00:00:00Z`,
          pageViews: 0,
          uniqueVisitors: 0,
        },
      ];
    }
  }

  return {
    range: parsed.range,
    activeNow: toCount(active?.active_now),
    uniqueVisitors: toCount(totals?.unique_visitors),
    returningVisitors: toCount(returning?.returning_visitors),
    pageViews: toCount(totals?.page_views),
    series,
    generatedAt: now.toISOString(),
  };
}
