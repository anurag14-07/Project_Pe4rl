import { and, asc, desc, eq, gt, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import { type AnyPgColumn, bigint, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Database } from "../client";
import { users } from "../schema";
import { decodeCursor, encodeCursor, parseInput, UUID_REGEX } from "./cursor";
import type { Page } from "./repos";

// Materialized views live outside src/schema so drizzle-kit never tries to
// create them as tables; migrations 0001 own their definition.
const leaderboardAllTime = pgTable("leaderboard_all_time", {
  userId: uuid("user_id").notNull(),
  totalPoints: bigint("total_points", { mode: "bigint" }).notNull(),
  eventCount: bigint("event_count", { mode: "bigint" }).notNull(),
  lastEventAt: timestamp("last_event_at", { withTimezone: true, mode: "date" }),
});

const leaderboardMonthly = pgTable("leaderboard_monthly", {
  userId: uuid("user_id").notNull(),
  month: timestamp("month", { withTimezone: true, mode: "date" }).notNull(),
  totalPoints: bigint("total_points", { mode: "bigint" }).notNull(),
  eventCount: bigint("event_count", { mode: "bigint" }).notNull(),
});

export interface LeaderboardEntry {
  readonly userId: string;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly totalPoints: string;
  readonly eventCount: string;
}

const getLeaderboardSchema = z
  .object({
    period: z.enum(["all_time", "monthly"]).default("all_time"),
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),
    cursor: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(100).default(20),
  })
  .refine((value) => value.month === undefined || value.period === "monthly", {
    message: "month is only valid with period=monthly",
    path: ["month"],
  });

export type GetLeaderboardInput = z.input<typeof getLeaderboardSchema>;

const leaderboardCursorSchema = z.object({
  p: z.string().regex(/^-?\d+$/),
  u: z.string().regex(UUID_REGEX),
});

function parseMonth(month: string | undefined): Date | undefined {
  if (month === undefined) {
    return undefined;
  }
  const [year, monthNumber] = month.split("-");
  return new Date(Date.UTC(Number(year), Number(monthNumber) - 1, 1));
}

export async function getLeaderboard(
  db: Database,
  input: GetLeaderboardInput = {},
): Promise<Page<LeaderboardEntry>> {
  const filters = parseInput(getLeaderboardSchema, input);
  const cursor =
    filters.cursor === undefined
      ? undefined
      : decodeCursor(filters.cursor, leaderboardCursorSchema);

  const cursorCondition = (pointsColumn: AnyPgColumn): SQL | undefined =>
    cursor === undefined
      ? undefined
      : or(
          lt(pointsColumn, BigInt(cursor.p)),
          and(eq(pointsColumn, BigInt(cursor.p)), gt(users.id, cursor.u)),
        );

  let rows: Array<{
    userId: string;
    login: string;
    avatarUrl: string | null;
    totalPoints: bigint;
    eventCount: bigint;
  }>;

  if (filters.period === "monthly") {
    const monthDate = parseMonth(filters.month);
    const monthCondition =
      monthDate === undefined
        ? sql`${leaderboardMonthly.month} = (date_trunc('month', timezone('UTC', now())) AT TIME ZONE 'UTC')`
        : eq(leaderboardMonthly.month, monthDate);
    const conditions: SQL[] = [isNull(users.bannedAt), monthCondition];
    const condition = cursorCondition(leaderboardMonthly.totalPoints);
    if (condition !== undefined) {
      conditions.push(condition);
    }
    rows = await db
      .select({
        userId: leaderboardMonthly.userId,
        login: users.login,
        avatarUrl: users.avatarUrl,
        totalPoints: leaderboardMonthly.totalPoints,
        eventCount: leaderboardMonthly.eventCount,
      })
      .from(leaderboardMonthly)
      .innerJoin(users, eq(users.id, leaderboardMonthly.userId))
      .where(and(...conditions))
      .orderBy(desc(leaderboardMonthly.totalPoints), asc(users.id))
      .limit(filters.limit + 1);
  } else {
    const conditions: SQL[] = [isNull(users.bannedAt)];
    const condition = cursorCondition(leaderboardAllTime.totalPoints);
    if (condition !== undefined) {
      conditions.push(condition);
    }
    rows = await db
      .select({
        userId: leaderboardAllTime.userId,
        login: users.login,
        avatarUrl: users.avatarUrl,
        totalPoints: leaderboardAllTime.totalPoints,
        eventCount: leaderboardAllTime.eventCount,
      })
      .from(leaderboardAllTime)
      .innerJoin(users, eq(users.id, leaderboardAllTime.userId))
      .where(and(...conditions))
      .orderBy(desc(leaderboardAllTime.totalPoints), asc(users.id))
      .limit(filters.limit + 1);
  }

  const hasMore = rows.length > filters.limit;
  const pageRows = hasMore ? rows.slice(0, filters.limit) : rows;
  const items: LeaderboardEntry[] = pageRows.map((row) => ({
    userId: row.userId,
    login: row.login,
    avatarUrl: row.avatarUrl,
    totalPoints: row.totalPoints.toString(),
    eventCount: row.eventCount.toString(),
  }));

  const last = pageRows[pageRows.length - 1];
  return {
    items,
    nextCursor:
      hasMore && last !== undefined
        ? encodeCursor({ p: last.totalPoints.toString(), u: last.userId })
        : null,
  };
}

export async function refreshLeaderboards(db: Database): Promise<void> {
  await db.execute(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY leaderboard_all_time`);
  await db.execute(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY leaderboard_monthly`);
}
