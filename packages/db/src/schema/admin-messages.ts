import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminMessageAudienceEnum } from "./enums";
import { users } from "./users";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

/**
 * Admin-authored in-app messages: broadcast to every active user or a direct
 * message to one user by GitHub username. Delivery happens through
 * `user_notifications` rows in the same transaction.
 */
export const adminMessages = pgTable(
  "admin_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sentBy: uuid("sent_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    audience: adminMessageAudienceEnum("audience").notNull(),
    targetUserId: uuid("target_user_id").references(() => users.id, { onDelete: "restrict" }),
    body: text("body").notNull(),
    createdAt: timestamptz("created_at"),
  },
  (table) => [
    index("admin_messages_created_at_idx").on(table.createdAt.desc(), table.id.desc()),
    index("admin_messages_target_user_idx").on(table.targetUserId, table.createdAt.desc()),
    check("admin_messages_body_check", sql`length(btrim(${table.body})) > 0`),
    check(
      "admin_messages_target_check",
      sql`(${table.audience} = 'all' AND ${table.targetUserId} IS NULL) OR (${table.audience} = 'user' AND ${table.targetUserId} IS NOT NULL)`,
    ),
  ],
);
