import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

/**
 * Privacy-friendly first-party page-view counter. Only a pseudonymous
 * visitor HMAC and the normalized path are stored; no IP, user agent,
 * cookies, or cross-site identifiers are persisted.
 */
export const analyticsPageViews = pgTable(
  "analytics_page_views",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    path: text("path").notNull(),
    visitorHash: text("visitor_hash").notNull(),
    createdAt: timestamptz("created_at"),
  },
  (table) => [
    index("analytics_page_views_created_at_idx").on(table.createdAt.desc()),
    index("analytics_page_views_visitor_created_idx").on(table.visitorHash, table.createdAt),
    check(
      "analytics_page_views_path_check",
      sql`length(${table.path}) > 0 AND left(${table.path}, 1) = '/'`,
    ),
    check("analytics_page_views_visitor_hash_check", sql`${table.visitorHash} ~ '^[0-9a-f]{64}$'`),
  ],
);
