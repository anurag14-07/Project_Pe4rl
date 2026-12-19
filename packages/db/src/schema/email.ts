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
import { emailDeliveryStatusEnum } from "./enums";
import { submissions } from "./submissions";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

/**
 * Transactional email outbox. Every row stores a stable idempotency `key`
 * (`submission:<id>:<event>`), the already-rendered templates and delivery
 * state. Resend receives the same key as `Idempotency-Key`, so retries never
 * produce duplicate emails. The database — not email — stays the source of
 * truth for every submission and decision.
 */
export const emailDeliveries = pgTable(
  "email_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull(),
    /** Submission email event (`curator_pending`, `approved`, ...). */
    kind: text("kind").notNull(),
    submissionId: uuid("submission_id").references(() => submissions.id, {
      onDelete: "cascade",
    }),
    recipient: text("recipient").notNull(),
    subject: text("subject").notNull(),
    html: text("html").notNull(),
    text: text("text").notNull(),
    status: emailDeliveryStatusEnum("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamptz("next_attempt_at"),
    providerId: text("provider_id"),
    lastError: text("last_error"),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    uniqueIndex("email_deliveries_key_key").on(table.key),
    index("email_deliveries_pending_retry_idx")
      .on(table.nextAttemptAt, table.createdAt)
      .where(sql`${table.status} IN ('pending', 'failed')`),
    index("email_deliveries_submission_id_idx").on(table.submissionId),
    check("email_deliveries_key_check", sql`length(btrim(${table.key})) > 0`),
    check("email_deliveries_recipient_check", sql`length(btrim(${table.recipient})) > 0`),
    check("email_deliveries_attempts_check", sql`${table.attempts} >= 0`),
    check(
      "email_deliveries_sent_at_check",
      sql`(${table.status} = 'sent' AND ${table.sentAt} IS NOT NULL) OR (${table.status} <> 'sent' AND ${table.sentAt} IS NULL)`,
    ),
  ],
);
