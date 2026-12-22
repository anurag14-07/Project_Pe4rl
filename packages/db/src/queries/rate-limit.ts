import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { parseInput } from "./cursor";

/**
 * Postgres-backed fixed-window counters shared by every server instance.
 *
 * A single atomic upsert resets the window when it has expired and otherwise
 * increments the hit count. Denied hits never extend the window, so a client
 * cannot keep itself locked out past the advertised Retry-After. The table is
 * bounded by the distinct active keys; expired rows are safe to delete at any
 * time and the SQL below is idempotent under concurrent requests.
 */

const rateLimitRuleSchema = z
  .object({
    limit: z.number().int().min(1, "limit must be at least 1").max(1_000_000, "limit is too large"),
    windowSeconds: z
      .number()
      .int()
      .min(1, "windowSeconds must be at least 1")
      .max(86_400, "windowSeconds must be at most one day"),
  })
  .strict();
export type RateLimitRule = z.input<typeof rateLimitRuleSchema>;

const consumeRateLimitSchema = rateLimitRuleSchema
  .extend({
    bucketKey: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9:_./-]+$/, "bucketKey contains unsupported characters"),
    now: z.date().optional(),
  })
  .strict();
export type ConsumeRateLimitInput = z.input<typeof consumeRateLimitSchema>;

export interface RateLimitConsumption {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

export async function consumeRateLimit(
  db: Database,
  input: ConsumeRateLimitInput,
): Promise<RateLimitConsumption> {
  const parsed = parseInput(consumeRateLimitSchema, input);
  const now = parsed.now ?? new Date();
  const windowStart = new Date(now.getTime() - parsed.windowSeconds * 1000);

  const result = await db.execute<{ hit_count: number; window_started_at: Date | string }>(sql`
    INSERT INTO rate_limit_buckets (bucket_key, window_started_at, hit_count)
    VALUES (${parsed.bucketKey}, ${now}, 1)
    ON CONFLICT (bucket_key) DO UPDATE SET
      window_started_at = CASE
        WHEN rate_limit_buckets.window_started_at <= ${windowStart} THEN ${now}
        ELSE rate_limit_buckets.window_started_at
      END,
      hit_count = CASE
        WHEN rate_limit_buckets.window_started_at <= ${windowStart} THEN 1
        ELSE rate_limit_buckets.hit_count + 1
      END
    RETURNING hit_count, window_started_at
  `);

  const row = result.rows[0];
  if (row === undefined) {
    throw new Error("rate_limit_buckets upsert returned no row");
  }
  const hitCount = Number(row.hit_count);
  const windowStartedAt =
    row.window_started_at instanceof Date ? row.window_started_at : new Date(row.window_started_at);
  const allowed = hitCount <= parsed.limit;
  const resetAtMs = windowStartedAt.getTime() + parsed.windowSeconds * 1000;
  return {
    allowed,
    limit: parsed.limit,
    remaining: allowed ? Math.max(0, parsed.limit - hitCount) : 0,
    retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((resetAtMs - now.getTime()) / 1000)),
  };
}

export type RateLimitWindow = "minute" | "hour";

export interface RateLimitPolicy {
  readonly limit: number;
  readonly windowSeconds: number;
}

export const RATE_LIMITS = {
  claimStartPerUser: { limit: 10, windowSeconds: 60 },
  claimStartPerIp: { limit: 30, windowSeconds: 60 },
  claimAbandonPerUser: { limit: 20, windowSeconds: 60 },
  claimAbandonPerIp: { limit: 60, windowSeconds: 60 },
  claimsReadPerIp: { limit: 120, windowSeconds: 60 },
  submissionPerUser: { limit: 10, windowSeconds: 60 * 60 },
  submissionPerIp: { limit: 30, windowSeconds: 60 * 60 },
  notificationReadPerUser: { limit: 120, windowSeconds: 60 },
  notificationWritePerUser: { limit: 60, windowSeconds: 60 },
  notificationWritePerIp: { limit: 120, windowSeconds: 60 },
  accountExportPerUser: { limit: 5, windowSeconds: 60 * 60 },
  accountExportPerIp: { limit: 20, windowSeconds: 60 * 60 },
  accountDeletePerUser: { limit: 3, windowSeconds: 60 * 60 },
  accountDeletePerIp: { limit: 10, windowSeconds: 60 * 60 },
  adminMutationPerUser: { limit: 60, windowSeconds: 60 },
  adminMutationPerIp: { limit: 120, windowSeconds: 60 },
  analyticsCollectPerIp: { limit: 120, windowSeconds: 60 },
  analyticsReadPerUser: { limit: 240, windowSeconds: 60 },
  analyticsReadPerIp: { limit: 240, windowSeconds: 60 },
  revalidatePerIp: { limit: 60, windowSeconds: 60 },
} as const satisfies Record<string, RateLimitPolicy>;
