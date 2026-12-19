import { and, asc, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { emailDeliveries } from "../schema";
import { parseInput, QueryInputError, UUID_REGEX } from "./cursor";

/**
 * Transactional email outbox delivery helpers. Rows are inserted inside the
 * submission/decision transaction; the worker's `send-emails` job drains due
 * pending/failed rows with bounded exponential retries. Each row carries a
 * stable idempotency key so Resend never sends the same event twice.
 */

const uuidSchema = z.string().regex(UUID_REGEX);
const validDateSchema = z
  .date()
  .refine((value) => !Number.isNaN(value.getTime()), "must be a valid Date");

export type EmailDeliveryStatus = "pending" | "sent" | "failed";

export interface EmailDeliveryRecord {
  readonly id: string;
  readonly key: string;
  readonly kind: string;
  readonly submissionId: string | null;
  readonly recipient: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly status: EmailDeliveryStatus;
  readonly attempts: number;
  readonly nextAttemptAt: Date;
  readonly providerId: string | null;
  readonly lastError: string | null;
  readonly sentAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function toDelivery(row: typeof emailDeliveries.$inferSelect): EmailDeliveryRecord {
  return {
    id: row.id,
    key: row.key,
    kind: row.kind,
    submissionId: row.submissionId,
    recipient: row.recipient,
    subject: row.subject,
    html: row.html,
    text: row.text,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
    providerId: row.providerId,
    lastError: row.lastError,
    sentAt: row.sentAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const dueSchema = z
  .object({
    now: validDateSchema,
    limit: z.number().int().min(1).max(200).default(25),
    maxAttempts: z.number().int().min(1).max(20).default(5),
  })
  .strict();
export type ListDueEmailDeliveriesInput = z.input<typeof dueSchema>;

/** Due pending/failed deliveries ordered by next attempt then age. */
export async function listDueEmailDeliveries(
  db: Database,
  input: ListDueEmailDeliveriesInput,
): Promise<EmailDeliveryRecord[]> {
  const parsed = parseInput(dueSchema, input);
  const rows = await db
    .select()
    .from(emailDeliveries)
    .where(
      and(
        inArray(emailDeliveries.status, ["pending", "failed"]),
        lt(emailDeliveries.attempts, parsed.maxAttempts),
        sql`${emailDeliveries.nextAttemptAt} <= ${parsed.now}`,
      ),
    )
    .orderBy(
      asc(emailDeliveries.nextAttemptAt),
      asc(emailDeliveries.createdAt),
      asc(emailDeliveries.id),
    )
    .limit(parsed.limit);
  return rows.map(toDelivery);
}

const sentSchema = z
  .object({
    id: uuidSchema,
    providerId: z.string().trim().min(1).max(300),
    now: validDateSchema,
  })
  .strict();
export type MarkEmailDeliverySentInput = z.input<typeof sentSchema>;

/** Mark a delivery sent. Repeating the call is a no-op that returns false. */
export async function markEmailDeliverySent(
  db: Database,
  input: MarkEmailDeliverySentInput,
): Promise<boolean> {
  const parsed = parseInput(sentSchema, input);
  const updated = await db
    .update(emailDeliveries)
    .set({
      status: "sent",
      providerId: parsed.providerId,
      lastError: null,
      sentAt: parsed.now,
    })
    .where(and(eq(emailDeliveries.id, parsed.id), ne(emailDeliveries.status, "sent")))
    .returning({ id: emailDeliveries.id });
  return updated.length > 0;
}

const failedSchema = z
  .object({
    id: uuidSchema,
    error: z.string().trim().min(1).max(1000),
    now: validDateSchema,
    nextAttemptAt: validDateSchema,
  })
  .strict();
export type MarkEmailDeliveryFailedInput = z.input<typeof failedSchema>;

/**
 * Record a failed attempt and schedule the retry. Attempts increment exactly
 * once per call; the worker stops selecting the row once maxAttempts is hit.
 */
export async function markEmailDeliveryFailed(
  db: Database,
  input: MarkEmailDeliveryFailedInput,
): Promise<EmailDeliveryRecord | null> {
  const parsed = parseInput(failedSchema, input);
  if (parsed.nextAttemptAt.getTime() < parsed.now.getTime()) {
    throw new QueryInputError("nextAttemptAt must not be before now");
  }
  const [updated] = await db
    .update(emailDeliveries)
    .set({
      status: "failed",
      attempts: sql`${emailDeliveries.attempts} + 1`,
      lastError: parsed.error,
      nextAttemptAt: parsed.nextAttemptAt,
    })
    .where(and(eq(emailDeliveries.id, parsed.id), ne(emailDeliveries.status, "sent")))
    .returning();
  return updated === undefined ? null : toDelivery(updated);
}

const forSubmissionSchema = z.object({ submissionId: uuidSchema }).strict();
export type ListSubmissionEmailDeliveriesInput = z.input<typeof forSubmissionSchema>;

/** All queued/sent deliveries for a submission (newest events last). */
export async function listSubmissionEmailDeliveries(
  db: Database,
  input: ListSubmissionEmailDeliveriesInput,
): Promise<EmailDeliveryRecord[]> {
  const parsed = parseInput(forSubmissionSchema, input);
  const rows = await db
    .select()
    .from(emailDeliveries)
    .where(eq(emailDeliveries.submissionId, parsed.submissionId))
    .orderBy(asc(emailDeliveries.createdAt), asc(emailDeliveries.id));
  return rows.map(toDelivery);
}
