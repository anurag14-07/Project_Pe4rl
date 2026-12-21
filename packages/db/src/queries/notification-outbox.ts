import type { Database } from "../client";
import { userNotifications } from "../schema";

/**
 * Internal insert helper shared by transactions that emit in-app notifications.
 * Rows are idempotent through the unique notification dedupe key.
 */

export type DbTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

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

/** Normalize a site origin for building absolute URLs. */
export function trimSiteUrl(siteUrl: string): string {
  return siteUrl.replace(/\/+$/, "");
}
