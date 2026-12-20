import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  discoveryRequestStatusEnum,
  maintainerSourceEnum,
  qualityGateStatusEnum,
  repoReviewStateEnum,
  repoStatusEnum,
} from "./enums";
import { citext, tsvector } from "./types";
import { users } from "./users";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

export const repos = pgTable(
  "repos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    githubId: bigint("github_id", { mode: "bigint" }).notNull(),
    nodeId: text("node_id").notNull(),
    owner: citext("owner").notNull(),
    name: citext("name").notNull(),
    fullName: citext("full_name").notNull(),
    description: text("description"),
    summary: text("summary"),
    primaryLanguage: text("primary_language"),
    topics: text("topics").array().notNull().default(sql`'{}'::text[]`),
    licenseSpdx: text("license_spdx"),
    stars: integer("stars").notNull().default(0),
    forks: integer("forks").notNull().default(0),
    openIssuesCount: integer("open_issues_count").notNull().default(0),
    pushedAt: timestamp("pushed_at", { withTimezone: true, mode: "date" }),
    githubCreatedAt: timestamp("github_created_at", { withTimezone: true, mode: "date" }),
    defaultBranch: text("default_branch").notNull().default("main"),
    isArchived: boolean("is_archived").notNull().default(false),
    isFork: boolean("is_fork").notNull().default(false),
    status: repoStatusEnum("status").notNull().default("hidden"),
    /**
     * Human/operator review state, independent of `status`. A repo is public
     * only when both `review_state = 'approved'` and `status = 'listed'`.
     * Discovery creates rows as `pending`; dismissals stay dismissed forever
     * unless an explicit admin override records a reason.
     */
    reviewState: repoReviewStateEnum("review_state").notNull().default("pending"),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true, mode: "date" }),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "date" }),
    reviewReason: text("review_reason"),
    reviewDeferredUntil: timestamp("review_deferred_until", { withTimezone: true, mode: "date" }),
    discoveryEvidence: jsonb("discovery_evidence")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    qualityGateStatus: qualityGateStatusEnum("quality_gate_status").notNull().default("unknown"),
    listedAt: timestamp("listed_at", { withTimezone: true, mode: "date" }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true, mode: "date" }),
    syncEtag: text("sync_etag"),
    trendingScore: numeric("trending_score", { precision: 14, scale: 4 }).notNull().default("0"),
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(name::text, '')), 'A') ||
          setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
          setweight(to_tsvector('english', coalesce(summary, '')), 'C')`,
    ),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    uniqueIndex("repos_github_id_key").on(table.githubId),
    uniqueIndex("repos_node_id_key").on(table.nodeId),
    uniqueIndex("repos_full_name_key").on(table.fullName),
    index("repos_status_trending_idx").on(
      table.status,
      table.trendingScore.desc(),
      table.id.desc(),
    ),
    index("repos_review_status_trending_idx").on(
      table.reviewState,
      table.status,
      table.trendingScore.desc(),
      table.id.desc(),
    ),
    index("repos_review_state_pushed_idx").on(
      table.reviewState,
      table.pushedAt.desc(),
      table.fullName,
    ),
    index("repos_primary_language_idx").on(table.primaryLanguage),
    index("repos_topics_gin_idx").using("gin", table.topics),
    index("repos_search_vector_gin_idx").using("gin", table.searchVector),
    check("repos_stars_check", sql`${table.stars} >= 0`),
    check("repos_forks_check", sql`${table.forks} >= 0`),
    check("repos_open_issues_count_check", sql`${table.openIssuesCount} >= 0`),
    check(
      "repos_listed_at_check",
      sql`${table.status} <> 'listed' OR ${table.listedAt} IS NOT NULL`,
    ),
    check(
      "repos_listed_review_state_check",
      sql`${table.status} <> 'listed' OR ${table.reviewState} = 'approved'`,
    ),
    check(
      "repos_approval_metadata_check",
      sql`(${table.reviewState} = 'approved' AND ${table.approvedAt} IS NOT NULL) OR (${table.reviewState} <> 'approved' AND ${table.approvedAt} IS NULL AND ${table.approvedBy} IS NULL)`,
    ),
    // reviewed_by may be nulled by ON DELETE SET NULL while reviewed_at stays
    // as history; a reviewer id always requires its timestamp.
    check(
      "repos_review_metadata_check",
      sql`${table.reviewedBy} IS NULL OR ${table.reviewedAt} IS NOT NULL`,
    ),
    check(
      "repos_review_reason_check",
      sql`${table.reviewReason} IS NULL OR length(btrim(${table.reviewReason})) > 0`,
    ),
    check(
      "repos_dismissed_reason_check",
      sql`${table.reviewState} <> 'dismissed' OR (${table.reviewReason} IS NOT NULL AND length(btrim(${table.reviewReason})) > 0)`,
    ),
    check(
      "repos_discovery_evidence_check",
      sql`jsonb_typeof(${table.discoveryEvidence}) = 'object'`,
    ),
  ],
);

/**
 * Durable ingestion outbox. Admin approval upserts one row per repo
 * (idempotent on repo_id); schedule-sync drains unprocessed rows after its
 * quota guard and enqueues `sync-repo`, then stamps `processed_at`. Keeping
 * this in Postgres means an approval is never lost when pg-boss or the worker
 * restarts between the HTTP request and the queue handoff.
 */
export const repoIngestionQueue = pgTable(
  "repo_ingestion_queue",
  {
    repoId: uuid("repo_id")
      .primaryKey()
      .references(() => repos.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    requestedAt: timestamptz("requested_at"),
    processedAt: timestamp("processed_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    index("repo_ingestion_queue_pending_idx")
      .on(table.requestedAt, table.repoId)
      .where(sql`${table.processedAt} IS NULL`),
    check("repo_ingestion_queue_reason_check", sql`length(btrim(${table.reason})) > 0`),
  ],
);

export const repoMaintainers = pgTable(
  "repo_maintainers",
  {
    repoId: uuid("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    githubLogin: citext("github_login").notNull(),
    source: maintainerSourceEnum("source").notNull(),
    rank: integer("rank").notNull(),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    primaryKey({
      name: "repo_maintainers_pkey",
      columns: [table.repoId, table.githubLogin, table.source],
    }),
    check("repo_maintainers_rank_check", sql`${table.rank} >= 0`),
  ],
);

/**
 * Admin-triggered repository discovery requests. Web inserts a durable
 * `queued` row (at most one queued/running request may exist); the worker
 * claims it, searches GitHub with the existing quality rules and records up to
 * `result_limit` passing candidates in `repo_discovery_request_items`.
 */
export const repoDiscoveryRequests = pgTable(
  "repo_discovery_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    status: discoveryRequestStatusEnum("status").notNull().default("queued"),
    requestedAt: timestamptz("requested_at"),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    resultLimit: integer("result_limit").notNull().default(50),
    stats: jsonb("stats").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    errorMessage: text("error_message"),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    uniqueIndex("repo_discovery_requests_single_active_idx")
      .on(sql`((${table.status} IN ('queued', 'running')))`)
      .where(sql`${table.status} IN ('queued', 'running')`),
    index("repo_discovery_requests_queued_idx")
      .on(table.requestedAt, table.id)
      .where(sql`${table.status} = 'queued'`),
    index("repo_discovery_requests_latest_idx").on(table.createdAt.desc(), table.id.desc()),
    check(
      "repo_discovery_requests_result_limit_check",
      sql`${table.resultLimit} >= 1 AND ${table.resultLimit} <= 50`,
    ),
    check("repo_discovery_requests_stats_check", sql`jsonb_typeof(${table.stats}) = 'object'`),
    check(
      "repo_discovery_requests_error_message_check",
      sql`${table.errorMessage} IS NULL OR length(btrim(${table.errorMessage})) > 0`,
    ),
    check(
      "repo_discovery_requests_status_state_check",
      sql`(
        (${table.status} = 'queued' AND ${table.startedAt} IS NULL AND ${table.finishedAt} IS NULL AND ${table.errorMessage} IS NULL) OR
        (${table.status} = 'running' AND ${table.startedAt} IS NOT NULL AND ${table.finishedAt} IS NULL AND ${table.errorMessage} IS NULL) OR
        (${table.status} = 'completed' AND ${table.startedAt} IS NOT NULL AND ${table.finishedAt} IS NOT NULL AND ${table.errorMessage} IS NULL) OR
        (${table.status} = 'failed' AND ${table.startedAt} IS NOT NULL AND ${table.finishedAt} IS NOT NULL AND ${table.errorMessage} IS NOT NULL)
      )`,
    ),
  ],
);

export const repoDiscoveryRequestItems = pgTable(
  "repo_discovery_request_items",
  {
    requestId: uuid("request_id")
      .notNull()
      .references(() => repoDiscoveryRequests.id, { onDelete: "cascade" }),
    repoId: uuid("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    createdAt: timestamptz("created_at"),
  },
  (table) => [
    primaryKey({
      name: "repo_discovery_request_items_pkey",
      columns: [table.requestId, table.repoId],
    }),
    uniqueIndex("repo_discovery_request_items_position_key").on(table.requestId, table.position),
    check("repo_discovery_request_items_position_check", sql`${table.position} >= 1`),
  ],
);

export const repoSnapshots = pgTable(
  "repo_snapshots",
  {
    repoId: uuid("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    stars: integer("stars").notNull(),
    forks: integer("forks").notNull(),
    openIssues: integer("open_issues").notNull(),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    primaryKey({
      name: "repo_snapshots_pkey",
      columns: [table.repoId, table.day],
    }),
    check("repo_snapshots_stars_check", sql`${table.stars} >= 0`),
    check("repo_snapshots_forks_check", sql`${table.forks} >= 0`),
    check("repo_snapshots_open_issues_check", sql`${table.openIssues} >= 0`),
  ],
);
