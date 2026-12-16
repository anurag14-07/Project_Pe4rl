import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { claims } from "./claims";
import { pointReasonEnum } from "./enums";
import { users } from "./users";

/**
 * Append-only points ledger. No updated_at; UPDATE, DELETE and TRUNCATE are
 * rejected by triggers created in migration 0001. Negative points are allowed
 * (reverts and adjustments).
 */
export const pointEvents = pgTable(
  "point_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    claimId: uuid("claim_id").references(() => claims.id, { onDelete: "restrict" }),
    prNodeId: text("pr_node_id").notNull(),
    prUrl: text("pr_url").notNull(),
    points: integer("points").notNull(),
    reason: pointReasonEnum("reason").notNull(),
    meta: jsonb("meta").notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("point_events_user_id_pr_node_id_reason_key").on(
      table.userId,
      table.prNodeId,
      table.reason,
    ),
    index("point_events_user_id_created_at_idx").on(table.userId, table.createdAt),
    index("point_events_created_at_idx").on(table.createdAt),
  ],
);
