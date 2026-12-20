import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { notificationKindEnum } from "./enums";
import { users } from "./users";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

/**
 * Lightweight in-app notifications for points awards and decoration unlocks.
 * `dedupe_key` makes inserts idempotent; `read_at` supports toast dismissal.
 */
export const userNotifications = pgTable(
  "user_notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: notificationKindEnum("kind").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    href: text("href"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    readAt: timestamp("read_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamptz("created_at"),
  },
  (table) => [
    uniqueIndex("user_notifications_dedupe_key_key").on(table.dedupeKey),
    index("user_notifications_user_unread_idx")
      .on(table.userId, table.createdAt.desc(), table.id.desc())
      .where(sql`${table.readAt} IS NULL`),
    index("user_notifications_user_created_idx").on(
      table.userId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check("user_notifications_title_check", sql`length(btrim(${table.title})) > 0`),
    check("user_notifications_body_check", sql`length(btrim(${table.body})) > 0`),
  ],
);
