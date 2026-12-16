import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { parseInput, UUID_REGEX } from "./cursor";

const userIdSchema = z.object({ userId: z.string().regex(UUID_REGEX) });
export type GetUserTotalsInput = z.input<typeof userIdSchema>;

export interface UserTotals {
  readonly userId: string;
  readonly allTimePoints: string;
  readonly monthPoints: string;
  readonly eventCount: string;
}

/**
 * Exact point totals straight from the append-only ledger (uses the
 * point_events (user_id, created_at) index). monthPoints covers the current
 * UTC calendar month.
 */
export async function getUserTotals(db: Database, input: GetUserTotalsInput): Promise<UserTotals> {
  const { userId } = parseInput(userIdSchema, input);
  const result = await db.execute<{
    all_time_points: string;
    month_points: string;
    event_count: string;
  }>(sql`
    SELECT
      coalesce(sum(points), 0)::bigint AS all_time_points,
      coalesce(
        sum(points) FILTER (
          WHERE created_at >= (date_trunc('month', timezone('UTC', now())) AT TIME ZONE 'UTC')
        ),
        0
      )::bigint AS month_points,
      count(*)::bigint AS event_count
    FROM point_events
    WHERE user_id = ${userId}
  `);
  const row = result.rows[0];
  return {
    userId,
    allTimePoints: row?.all_time_points ?? "0",
    monthPoints: row?.month_points ?? "0",
    eventCount: row?.event_count ?? "0",
  };
}
