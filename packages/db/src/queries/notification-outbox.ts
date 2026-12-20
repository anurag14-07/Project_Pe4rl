import { z } from "zod";
import type { Database } from "../client";
import { emailDeliveries, userNotifications } from "../schema";

/**
 * Internal insert helpers shared by the award transaction and the decoration
 * evaluator. Both run inside a transaction; rows are idempotent through the
 * unique notification dedupe key and the email outbox key.
 */

export type DbTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const renderedEmailSchema = z
  .object({
    subject: z.string().min(1).max(500),
    html: z.string().min(1).max(200_000),
    text: z.string().min(1).max(200_000),
  })
  .strict();

const emailRecipientSchema = z.string().trim().min(3).max(320).email();

export interface UserNotificationInsert {
  readonly userId: string;
  readonly kind: "points_awarded" | "decoration_unlocked";
  readonly dedupeKey: string;
  readonly title: string;
  readonly body: string;
  readonly href: string | null;
  readonly payload: Record<string, unknown>;
  readonly createdAt: Date;
}

export async function insertUserNotification(
  tx: DbTransaction,
  input: UserNotificationInsert,
): Promise<boolean> {
  const inserted = await tx
    .insert(userNotifications)
    .values({
      userId: input.userId,
      kind: input.kind,
      dedupeKey: input.dedupeKey,
      title: input.title,
      body: input.body,
      href: input.href,
      payload: input.payload,
      createdAt: input.createdAt,
    })
    .onConflictDoNothing({ target: userNotifications.dedupeKey })
    .returning({ id: userNotifications.id });
  return inserted.length > 0;
}

export interface NotificationEmailInsert {
  readonly key: string;
  readonly kind: "points_awarded" | "decoration_unlocked";
  readonly recipient: string;
  readonly rendered: {
    readonly subject: string;
    readonly html: string;
    readonly text: string;
  };
}

/** Queue an optional notification email; invalid addresses are skipped quietly. */
export async function insertNotificationEmail(
  tx: DbTransaction,
  input: NotificationEmailInsert,
): Promise<boolean> {
  const recipient = emailRecipientSchema.safeParse(input.recipient);
  if (!recipient.success) return false;
  const rendered = renderedEmailSchema.parse(input.rendered);
  const inserted = await tx
    .insert(emailDeliveries)
    .values({
      key: input.key,
      kind: input.kind,
      submissionId: null,
      recipient: recipient.data,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      status: "pending",
    })
    .onConflictDoNothing({ target: emailDeliveries.key })
    .returning({ id: emailDeliveries.id });
  return inserted.length > 0;
}

/** Normalize a site origin for building absolute notification URLs. */
export function trimSiteUrl(siteUrl: string): string {
  return siteUrl.replace(/\/+$/, "");
}
