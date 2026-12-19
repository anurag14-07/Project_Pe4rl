import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { claimStatusEnum, difficultyEnum } from "./enums";
import { issues } from "./issues";
import { users } from "./users";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

/**
 * A claim freezes rating, derived difficulty and points at claim time. Legacy
 * claims keep their historical 3-tier points and gain a backfilled rating.
 * Several users may hold active claims on the same issue (no partial unique
 * index on issue_id); the first merged PR that closes the issue wins in
 * application logic.
 */
export const claims = pgTable(
  "claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "restrict" }),
    difficultyAtClaim: difficultyEnum("difficulty_at_claim"),
    ratingAtClaim: integer("rating_at_claim").notNull(),
    pointsAtClaim: integer("points_at_claim").notNull(),
    claimedAt: timestamptz("claimed_at"),
    status: claimStatusEnum("status").notNull().default("active"),
    resolvedPrNodeId: text("resolved_pr_node_id"),
    resolvedPrUrl: text("resolved_pr_url"),
    resolvedPrNumber: integer("resolved_pr_number"),
    /** Machine-readable reason for rejected/expired claims; never cleared on terminal rows. */
    statusReason: text("status_reason"),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    uniqueIndex("claims_user_id_issue_id_key").on(table.userId, table.issueId),
    index("claims_user_status_idx").on(table.userId, table.status),
    index("claims_user_claimed_at_idx").on(table.userId, table.claimedAt, table.id),
    index("claims_status_claimed_at_idx").on(table.status, table.claimedAt),
    index("claims_status_updated_at_idx").on(table.status, table.updatedAt),
    index("claims_issue_id_idx").on(table.issueId),
    check("claims_points_at_claim_check", sql`${table.pointsAtClaim} >= 0`),
    check(
      "claims_rating_at_claim_check",
      sql`(${table.ratingAtClaim} >= 100 AND ${table.ratingAtClaim} <= 3000 AND ${table.ratingAtClaim} % 100 = 0) OR (${table.ratingAtClaim} >= 500 AND ${table.ratingAtClaim} <= 2500 AND ${table.ratingAtClaim} % 10 = 0)`,
    ),
    check(
      "claims_merged_pr_check",
      sql`${table.status} <> 'merged' OR ${table.resolvedPrNodeId} IS NOT NULL`,
    ),
    check(
      "claims_resolved_pr_number_check",
      sql`${table.resolvedPrNumber} IS NULL OR ${table.resolvedPrNumber} > 0`,
    ),
    check(
      "claims_status_reason_check",
      sql`${table.statusReason} IS NULL OR length(btrim(${table.statusReason})) > 0`,
    ),
  ],
);
