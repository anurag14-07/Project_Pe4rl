import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { decodeCursor, encodeCursor, parseInput, UUID_REGEX } from "./cursor";
import type { Page } from "./repos";

/**
 * Leaderboard reads come from the refreshed materialized views (all-time,
 * monthly, per-language). Ranks are computed in SQL with ROW_NUMBER over the
 * exact user-filtered rows; keyset pagination matches the deterministic order
 * `points DESC, earliest reached_at ASC NULLS LAST, lower(login) ASC`.
 * Users banned or abuse-flagged are excluded until an admin clears the flag.
 */

const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

export const leaderboardPeriods = ["all_time", "monthly", "language"] as const;
export type LeaderboardPeriod = (typeof leaderboardPeriods)[number];

const getLeaderboardSchema = z
  .object({
    period: z.enum(leaderboardPeriods).default("all_time"),
    month: z.string().regex(monthPattern).optional(),
    language: z.string().trim().min(1).max(64).optional(),
    cursor: z.string().trim().min(1).optional(),
    startAtUserId: z.string().regex(UUID_REGEX).optional(),
    limit: z.number().int().min(1).max(100).default(20),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.month !== undefined && value.period !== "monthly") {
      ctx.addIssue({
        code: "custom",
        path: ["month"],
        message: "month is only valid with period=monthly",
      });
    }
    if (value.period === "language" && value.language === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["language"],
        message: "language is required with period=language",
      });
    }
    if (value.period !== "language" && value.language !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["language"],
        message: "language is only valid with period=language",
      });
    }
    if (value.cursor !== undefined && value.startAtUserId !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["startAtUserId"],
        message: "cursor and startAtUserId cannot be combined",
      });
    }
  });

export type GetLeaderboardInput = z.input<typeof getLeaderboardSchema>;

const leaderboardCursorSchema = z.object({
  p: z.string().regex(/^-?\d+$/),
  r: z.string().regex(/^(|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/),
  l: z.string().min(1).max(100),
});

interface CursorPayload {
  readonly points: string;
  readonly reachedAt: string;
  readonly login: string;
}

interface RawLeaderboardRow extends Record<string, unknown> {
  readonly user_id: string;
  readonly login: string;
  readonly avatar_url: string | null;
  readonly total_points: string;
  readonly event_count: string;
  readonly reached_at: Date | string | null;
  readonly rank: string;
}

export interface LeaderboardEntry {
  readonly userId: string;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly rank: string;
  readonly totalPoints: string;
  readonly eventCount: string;
  readonly reachedAt: string | null;
}

export interface LeaderboardPosition {
  readonly rank: string;
  readonly totalPoints: string;
  readonly login: string;
  readonly reachedAt: string | null;
}

function parseMonth(month: string | undefined): Date | undefined {
  if (month === undefined) {
    return undefined;
  }
  const [year, monthNumber] = month.split("-");
  return new Date(Date.UTC(Number(year), Number(monthNumber) - 1, 1));
}

function reachedAtIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function encodeEntryCursor(entry: {
  points: string;
  reachedAt: string | null;
  login: string;
}): string {
  return encodeCursor({ p: entry.points, r: entry.reachedAt ?? "", l: entry.login });
}

interface SourceContext {
  readonly period: LeaderboardPeriod;
  readonly month?: string;
  readonly language?: string;
}

function sourceCte(ctx: SourceContext): SQL {
  const filters: SQL[] = [sql`u.banned_at IS NULL`, sql`u.abuse_flagged_at IS NULL`];
  if (ctx.period === "monthly") {
    const monthDate = parseMonth(ctx.month);
    filters.push(
      monthDate === undefined
        ? sql`v.month = (date_trunc('month', timezone('UTC', now())) AT TIME ZONE 'UTC')`
        : sql`v.month = ${monthDate.toISOString()}::timestamptz`,
    );
  }
  if (ctx.period === "language" && ctx.language !== undefined) {
    filters.push(sql`v.language = ${ctx.language}`);
  }
  const view =
    ctx.period === "monthly"
      ? sql.raw("leaderboard_monthly")
      : ctx.period === "language"
        ? sql.raw("leaderboard_language")
        : sql.raw("leaderboard_all_time");
  const where = sql.join(filters, sql` AND `);
  return sql`
    ranked AS (
      SELECT
        v.user_id,
        u.login::text AS login,
        u.avatar_url,
        v.total_points,
        v.event_count,
        v.reached_at,
        ROW_NUMBER() OVER (
          ORDER BY v.total_points DESC, v.reached_at ASC NULLS LAST, lower(u.login::text) ASC
        ) AS rank
      FROM ${view} v
      JOIN users u ON u.id = v.user_id
      WHERE ${where}
    )
  `;
}

function cursorWhere(cursor: CursorPayload | undefined, inclusive: boolean): SQL {
  if (cursor === undefined) {
    return sql``;
  }
  const comparison = inclusive ? sql`>=` : sql`>`;
  const reached =
    cursor.reachedAt === ""
      ? sql`reached_at IS NULL AND lower(login) ${comparison} lower(${cursor.login})`
      : sql`(reached_at IS NULL OR reached_at > ${cursor.reachedAt}::timestamptz OR (reached_at = ${cursor.reachedAt}::timestamptz AND lower(login) ${comparison} lower(${cursor.login})))`;
  return sql`WHERE (
    total_points < ${cursor.points}::bigint
    OR (total_points = ${cursor.points}::bigint AND (${reached}))
  )`;
}

function toEntry(row: RawLeaderboardRow): LeaderboardEntry {
  return {
    userId: row.user_id,
    login: row.login,
    avatarUrl: row.avatar_url,
    rank: row.rank.toString(),
    totalPoints: row.total_points.toString(),
    eventCount: row.event_count.toString(),
    reachedAt: reachedAtIso(row.reached_at),
  };
}

async function fetchPosition(
  db: Database,
  ctx: SourceContext,
  userId: string,
): Promise<(LeaderboardPosition & { readonly user_id: string }) | null> {
  const result = await db.execute<RawLeaderboardRow>(sql`
    WITH ${sourceCte(ctx)}
    SELECT user_id, login, avatar_url, total_points, event_count, reached_at, rank
    FROM ranked
    WHERE user_id = ${userId}::uuid
    LIMIT 1
  `);
  const row = result.rows[0];
  if (row === undefined) return null;
  return {
    user_id: row.user_id,
    rank: row.rank.toString(),
    totalPoints: row.total_points.toString(),
    login: row.login,
    reachedAt: reachedAtIso(row.reached_at),
  };
}

/**
 * Ranked keyset page from the materialized leaderboard views.
 *
 * `startAtUserId` starts the page at that user's row (inclusive keyset, no
 * OFFSET), so "jump to me" works without scanning earlier rows and the rank
 * shown is always the absolute SQL rank.
 */
export async function getLeaderboard(
  db: Database,
  input: GetLeaderboardInput = {},
): Promise<Page<LeaderboardEntry>> {
  const filters = parseInput(getLeaderboardSchema, input);
  const ctx: SourceContext = {
    period: filters.period,
    ...(filters.month !== undefined ? { month: filters.month } : {}),
    ...(filters.language !== undefined ? { language: filters.language } : {}),
  };

  let cursor: CursorPayload | undefined;
  let inclusive = false;
  if (filters.cursor !== undefined) {
    const decoded = decodeCursor(filters.cursor, leaderboardCursorSchema);
    cursor = { points: decoded.p, reachedAt: decoded.r, login: decoded.l };
  } else if (filters.startAtUserId !== undefined) {
    const position = await fetchPosition(db, ctx, filters.startAtUserId);
    if (position === null) {
      return { items: [], nextCursor: null };
    }
    cursor = {
      points: position.totalPoints,
      reachedAt: position.reachedAt ?? "",
      login: position.login,
    };
    inclusive = true;
  }

  const where = cursorWhere(cursor, inclusive);
  const result = await db.execute<RawLeaderboardRow>(sql`
    WITH ${sourceCte(ctx)}
    SELECT user_id, login, avatar_url, total_points, event_count, reached_at, rank
    FROM ranked
    ${where}
    ORDER BY total_points DESC, reached_at ASC NULLS LAST, lower(login) ASC
    LIMIT ${filters.limit + 1}
  `);

  const rows = result.rows;
  const hasMore = rows.length > filters.limit;
  const pageRows = hasMore ? rows.slice(0, filters.limit) : rows;
  const items = pageRows.map(toEntry);
  const last = pageRows[pageRows.length - 1];
  return {
    items,
    nextCursor:
      hasMore && last !== undefined
        ? encodeEntryCursor({
            points: last.total_points.toString(),
            reachedAt: reachedAtIso(last.reached_at),
            login: last.login,
          })
        : null,
  };
}

export const getLeaderboardPositionInputSchema = z
  .object({
    period: z.enum(leaderboardPeriods).default("all_time"),
    month: z.string().regex(monthPattern).optional(),
    language: z.string().trim().min(1).max(64).optional(),
    userId: z.string().regex(UUID_REGEX),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.month !== undefined && value.period !== "monthly") {
      ctx.addIssue({ code: "custom", path: ["month"], message: "month only with monthly" });
    }
    if (value.period === "language" && value.language === undefined) {
      ctx.addIssue({ code: "custom", path: ["language"], message: "language required" });
    }
    if (value.period !== "language" && value.language !== undefined) {
      ctx.addIssue({ code: "custom", path: ["language"], message: "language only with language" });
    }
  });

export type GetLeaderboardPositionInput = z.input<typeof getLeaderboardPositionInputSchema>;

/** Absolute rank and row values for the signed-in user, or null when excluded. */
export async function getLeaderboardPosition(
  db: Database,
  input: GetLeaderboardPositionInput,
): Promise<LeaderboardPosition | null> {
  const parsed = parseInput(getLeaderboardPositionInputSchema, input);
  const position = await fetchPosition(
    db,
    {
      period: parsed.period,
      ...(parsed.month !== undefined ? { month: parsed.month } : {}),
      ...(parsed.language !== undefined ? { language: parsed.language } : {}),
    },
    parsed.userId,
  );
  if (position === null) return null;
  return {
    rank: position.rank,
    totalPoints: position.totalPoints,
    login: position.login,
    reachedAt: position.reachedAt,
  };
}

export interface LeaderboardLanguageOption {
  readonly language: string;
  readonly userCount: string;
}

/** Distinct languages present in the refreshed language leaderboard view. */
export async function listLeaderboardLanguages(db: Database): Promise<LeaderboardLanguageOption[]> {
  const result = await db.execute<{ language: string; user_count: string }>(sql`
    SELECT language, COUNT(*)::bigint AS user_count
    FROM leaderboard_language
    GROUP BY language
    ORDER BY language ASC
  `);
  return result.rows.map((row) => ({
    language: row.language,
    userCount: row.user_count.toString(),
  }));
}

export async function refreshLeaderboards(db: Database): Promise<void> {
  await db.execute(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY leaderboard_all_time`);
  await db.execute(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY leaderboard_monthly`);
  await db.execute(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY leaderboard_language`);
}
