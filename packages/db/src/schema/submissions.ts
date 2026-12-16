import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { submissionStatusEnum } from "./enums";
import { citext } from "./types";
import { users } from "./users";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

export const submissions = pgTable(
  "submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    submittedBy: uuid("submitted_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    repoUrl: text("repo_url").notNull(),
    owner: citext("owner").notNull(),
    name: citext("name").notNull(),
    pitch: text("pitch").notNull(),
    submitterIsOwner: boolean("submitter_is_owner"),
    status: submissionStatusEnum("status").notNull().default("pending"),
    rejectReason: text("reject_reason"),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamptz("created_at"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "date" }),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    uniqueIndex("submissions_pending_repo_url_key")
      .on(sql`lower(${table.repoUrl})`)
      .where(sql`${table.status} = 'pending'`),
    index("submissions_status_created_at_idx").on(table.status, table.createdAt),
    check(
      "submissions_reviewed_pair_check",
      sql`${table.reviewedBy} IS NULL OR ${table.reviewedAt} IS NOT NULL`,
    ),
    check(
      "submissions_reject_reason_check",
      sql`${table.rejectReason} IS NULL OR ${table.status} IN ('rejected', 'auto_rejected')`,
    ),
    check(
      "submissions_pending_check",
      sql`${table.status} <> 'pending' OR (${table.reviewedAt} IS NULL AND ${table.reviewedBy} IS NULL AND ${table.rejectReason} IS NULL)`,
    ),
  ],
);
