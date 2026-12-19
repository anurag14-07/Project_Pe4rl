import {
  type EmailDeliveryRecord,
  listDueEmailDeliveries,
  markEmailDeliveryFailed,
  markEmailDeliverySent,
} from "@osquest/db";
import { z } from "zod";
import type { JobContext } from "../context";
import type { SendEmailsPayload } from "../payloads";

/** Due deliveries attempted per tick. */
export const DEFAULT_SEND_EMAILS_LIMIT = 25;
/** Maximum delivery attempts before a row stays failed for an operator. */
export const MAX_EMAIL_ATTEMPTS = 5;
/** Exponential retry base: 60s, 2m, 4m, 8m, ... capped at one hour. */
export const EMAIL_RETRY_BASE_SECONDS = 60;
export const EMAIL_RETRY_MAX_SECONDS = 3600;

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const resendResponseSchema = z.object({ id: z.string().min(1).max(300) });

export function emailRetryDelaySeconds(attempts: number): number {
  const shift = Math.min(Math.max(Math.floor(attempts), 0), 10);
  return Math.min(EMAIL_RETRY_MAX_SECONDS, EMAIL_RETRY_BASE_SECONDS * 2 ** shift);
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 900);
}

function responseErrorDetail(bodyText: string, status: number): string {
  if (bodyText.trim().length === 0) return `Resend responded with HTTP ${status}`;
  try {
    const parsed = JSON.parse(bodyText) as { message?: unknown; name?: unknown };
    if (typeof parsed.message === "string" && parsed.message.trim().length > 0) {
      return `Resend responded with HTTP ${status}: ${parsed.message}`.slice(0, 900);
    }
  } catch {
    // fall through to raw body detail
  }
  return `Resend responded with HTTP ${status}: ${bodyText.trim()}`.slice(0, 900);
}

type SendResult =
  | { readonly ok: true; readonly providerId: string }
  | { readonly ok: false; readonly error: string };

async function sendWithResend(
  ctx: JobContext,
  apiKey: string,
  delivery: EmailDeliveryRecord,
): Promise<SendResult> {
  let response: Response;
  try {
    response = await ctx.fetchFn(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": delivery.key,
      },
      body: JSON.stringify({
        from: ctx.email.from,
        to: [delivery.recipient],
        subject: delivery.subject,
        html: delivery.html,
        text: delivery.text,
      }),
    });
  } catch (error) {
    return { ok: false, error: `Email provider request failed: ${safeErrorMessage(error)}` };
  }

  let bodyText = "";
  try {
    bodyText = await response.text();
  } catch (error) {
    return {
      ok: false,
      error: `Could not read email provider response: ${safeErrorMessage(error)}`,
    };
  }

  if (!response.ok) {
    return { ok: false, error: responseErrorDetail(bodyText, response.status) };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(bodyText);
  } catch {
    return { ok: false, error: "Resend returned an invalid JSON response" };
  }
  const parsed = resendResponseSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { ok: false, error: "Resend response did not include a message id" };
  }
  return { ok: true, providerId: parsed.data.id };
}

/**
 * Drain due `email_deliveries` rows through Resend's REST API. Every request
 * carries `Idempotency-Key: submission:<id>:<event>` (the delivery's unique
 * key), so worker retries or duplicate approvals never send the email twice.
 * Without `RESEND_API_KEY` the job leaves rows queued and records that fact.
 */
export async function sendEmailsHandler(
  ctx: JobContext,
  payload: SendEmailsPayload,
): Promise<void> {
  const apiKey = ctx.email.resendApiKey;
  if (apiKey === null) {
    ctx.stats.skippedNoConfig = true;
    return;
  }
  const now = ctx.now();
  const due = await listDueEmailDeliveries(ctx.db, {
    now,
    limit: payload.limit ?? DEFAULT_SEND_EMAILS_LIMIT,
    maxAttempts: MAX_EMAIL_ATTEMPTS,
  });
  let sent = 0;
  let failedAttempts = 0;
  let alreadySent = 0;

  try {
    for (const delivery of due) {
      if (ctx.signal.aborted) break;
      const result = await sendWithResend(ctx, apiKey, delivery);
      const attemptAt = ctx.now();
      if (result.ok) {
        const marked = await markEmailDeliverySent(ctx.db, {
          id: delivery.id,
          providerId: result.providerId,
          now: attemptAt,
        });
        if (marked) sent += 1;
        else alreadySent += 1;
        continue;
      }
      const nextAttemptAt = new Date(
        attemptAt.getTime() + emailRetryDelaySeconds(delivery.attempts) * 1000,
      );
      await markEmailDeliveryFailed(ctx.db, {
        id: delivery.id,
        error: result.error,
        now: attemptAt,
        nextAttemptAt,
      });
      failedAttempts += 1;
      ctx.stats.errors.push({ kind: "email_failed", message: result.error });
      ctx.logger.warn(
        { deliveryId: delivery.id, key: delivery.key, attempts: delivery.attempts + 1 },
        "email delivery attempt failed",
      );
    }
  } finally {
    ctx.stats.due = due.length;
    ctx.stats.sent = sent;
    ctx.stats.failedAttempts = failedAttempts;
    ctx.stats.alreadySent = alreadySent;
  }
}
