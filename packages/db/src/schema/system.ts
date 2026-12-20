import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { jobStatusEnum } from "./enums";
import { users } from "./users";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

export const jobRuns = pgTable(
  "job_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    startedAt: timestamptz("started_at"),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    status: jobStatusEnum("status").notNull().default("running"),
    stats: jsonb("stats").notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    index("job_runs_name_started_at_idx").on(table.name, table.startedAt.desc()),
    check(
      "job_runs_finished_at_check",
      sql`${table.finishedAt} IS NULL OR ${table.finishedAt} >= ${table.startedAt}`,
    ),
    check(
      "job_runs_status_finished_check",
      sql`(${table.status} = 'running' AND ${table.finishedAt} IS NULL) OR (${table.status} <> 'running' AND ${table.finishedAt} IS NOT NULL)`,
    ),
  ],
);

export const httpCache = pgTable(
  "http_cache",
  {
    cacheKey: text("cache_key").primaryKey(),
    etag: text("etag"),
    lastModified: text("last_modified"),
    bodyHash: text("body_hash"),
    fetchedAt: timestamptz("fetched_at"),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    check(
      "http_cache_validator_check",
      sql`${table.etag} IS NOT NULL OR ${table.lastModified} IS NOT NULL OR ${table.bodyHash} IS NOT NULL`,
    ),
  ],
);

/** Postgres-backed fixed-window counters for write-endpoint rate limits. */
export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    bucketKey: text("bucket_key").primaryKey(),
    windowStartedAt: timestamptz("window_started_at"),
    hitCount: integer("hit_count").notNull(),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [check("rate_limit_buckets_hit_count_check", sql`${table.hitCount} > 0`)],
);

export const aiDailyUsage = pgTable(
  "ai_daily_usage",
  {
    day: date("day", { mode: "string" }).primaryKey(),
    calls: integer("calls").notNull().default(0),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [check("ai_daily_usage_calls_check", sql`${table.calls} >= 0`)],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    target: text("target"),
    meta: jsonb("meta").notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamptz("created_at"),
  },
  (table) => [index("audit_log_created_at_idx").on(table.createdAt.desc())],
);
