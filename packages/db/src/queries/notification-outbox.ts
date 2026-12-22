import { z } from "zod";
import type { Database } from "../client";
import { userNotifications } from "../schema";
import { parseInput, UUID_REGEX } from "./cursor";

/**
 * Internal insert helper shared by transactions that emit in-app notifications.
 * Rows are idempotent through the unique notification dedupe key.
 */

export type DbTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type UserNotificationKind =
  "points_awarded" | "decoration_unlocked" | "welcome" | "admin_message";

export interface UserNotificationInsert {
  readonly userId: string;
  readonly kind: UserNotificationKind;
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

const ensureWelcomeSchema = z
  .object({
    userId: z.string().regex(UUID_REGEX),
    now: z.date().refine((value) => !Number.isNaN(value.getTime()), "must be a valid Date"),
  })
  .strict();
export type EnsureWelcomeNotificationInput = z.input<typeof ensureWelcomeSchema>;

/**
 * Idempotently creates the one-time welcome notification for a user signing in
 * (dedupe key `welcome:<userId>`). Called from the Auth.js `signIn` event, so
 * visitors who never sign in get no rows. Returns true when a new row landed.
 */
export async function ensureWelcomeNotification(
  db: Database,
  input: EnsureWelcomeNotificationInput,
): Promise<boolean> {
  const parsed = parseInput(ensureWelcomeSchema, input);
  const inserted = await db
    .insert(userNotifications)
    .values({
      userId: parsed.userId,
      kind: "welcome",
      dedupeKey: `welcome:${parsed.userId}`,
      title: "Welcome to MUGEN",
      body: "Browse hand-picked repositories, claim an issue, and earn EXP when your pull request is merged.",
      href: "/projects",
      payload: {},
      createdAt: parsed.now,
    })
    .onConflictDoNothing({ target: userNotifications.dedupeKey })
    .returning({ id: userNotifications.id });
  return inserted.length > 0;
}
