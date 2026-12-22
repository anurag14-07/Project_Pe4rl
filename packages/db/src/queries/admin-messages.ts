import { adminMessageBodySchema } from "@osquest/core";
import { and, desc, eq, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Database } from "../client";
import { adminMessages, auditLog, userNotifications, users } from "../schema";
import { parseInput, UUID_REGEX } from "./cursor";

/**
 * Admin-authored in-app messages (broadcast or DM by GitHub username).
 *
 * Delivery is a single transaction: the message row, one idempotent
 * `user_notifications` row per recipient (dedupe key
 * `admin_message:<messageId>:<userId>`) and an audit_log entry.
 */

const uuidSchema = z.string().regex(UUID_REGEX, "must be a UUID");
const validDateSchema = z
  .date()
  .refine((value) => !Number.isNaN(value.getTime()), "must be a valid Date");
const loginSchema = z
  .string({ error: "Enter a GitHub username." })
  .trim()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/, "Enter a valid GitHub username.");

const sendAdminMessageSchema = z
  .object({
    actorId: uuidSchema,
    audience: z.enum(["all", "user"]),
    targetLogin: z.string().trim().max(100).optional(),
    body: adminMessageBodySchema,
    now: validDateSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.audience === "user") {
      if (value.targetLogin === undefined || value.targetLogin.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["targetLogin"],
          message: "Enter the GitHub username to message.",
        });
        return;
      }
      const parsed = loginSchema.safeParse(value.targetLogin);
      if (!parsed.success) {
        ctx.addIssue({
          code: "custom",
          path: ["targetLogin"],
          message: parsed.error.issues[0]?.message ?? "Enter a valid GitHub username.",
        });
      }
    }
  });
export type SendAdminMessageInput = z.input<typeof sendAdminMessageSchema>;

export interface AdminMessageRecord {
  readonly id: string;
  readonly audience: "all" | "user";
  readonly body: string;
  readonly senderLogin: string;
  readonly targetLogin: string | null;
  readonly createdAt: Date;
}

export type SendAdminMessageResult =
  | {
      readonly kind: "sent";
      readonly message: AdminMessageRecord;
      readonly recipientCount: number;
    }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" }
  | { readonly kind: "target_not_found"; readonly login: string };

/** Persist an admin message and fan out in-app notifications. */
export async function sendAdminMessage(
  db: Database,
  input: SendAdminMessageInput,
): Promise<SendAdminMessageResult> {
  const parsed = parseInput(sendAdminMessageSchema, input);
  return db.transaction(async (tx) => {
    const [actor] = await tx
      .select({
        id: users.id,
        login: users.login,
        role: users.role,
        bannedAt: users.bannedAt,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(eq(users.id, parsed.actorId));
    if (actor === undefined) return { kind: "actor_not_found" as const };
    if (actor.bannedAt !== null || actor.deletedAt !== null || actor.role !== "admin") {
      return { kind: "actor_forbidden" as const };
    }

    let target: { id: string; login: string } | undefined;
    if (parsed.audience === "user") {
      const requested = parsed.targetLogin ?? "";
      const [found] = await tx
        .select({
          id: users.id,
          login: users.login,
          bannedAt: users.bannedAt,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(eq(users.login, requested))
        .limit(1);
      if (found === undefined || found.bannedAt !== null || found.deletedAt !== null) {
        return { kind: "target_not_found" as const, login: requested };
      }
      target = { id: found.id, login: found.login };
    }

    const [inserted] = await tx
      .insert(adminMessages)
      .values({
        sentBy: actor.id,
        audience: parsed.audience,
        targetUserId: target?.id ?? null,
        body: parsed.body,
        createdAt: parsed.now,
      })
      .returning({ id: adminMessages.id, createdAt: adminMessages.createdAt });
    if (inserted === undefined) throw new Error("Admin message insert returned no row");

    let recipientCount = 0;
    if (target !== undefined) {
      const rows = await tx
        .insert(userNotifications)
        .values({
          userId: target.id,
          kind: "admin_message",
          dedupeKey: `admin_message:${inserted.id}:${target.id}`,
          title: "Message from MUGEN",
          body: parsed.body,
          href: null,
          payload: { messageId: inserted.id },
          createdAt: parsed.now,
        })
        .onConflictDoNothing({ target: userNotifications.dedupeKey })
        .returning({ id: userNotifications.id });
      recipientCount = rows.length;
    } else {
      const recipients = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(isNull(users.bannedAt), isNull(users.deletedAt)));
      const chunkSize = 500;
      for (let start = 0; start < recipients.length; start += chunkSize) {
        const chunk = recipients.slice(start, start + chunkSize);
        if (chunk.length === 0) continue;
        const rows = await tx
          .insert(userNotifications)
          .values(
            chunk.map((recipient) => ({
              userId: recipient.id,
              kind: "admin_message" as const,
              dedupeKey: `admin_message:${inserted.id}:${recipient.id}`,
              title: "Message from MUGEN",
              body: parsed.body,
              href: null,
              payload: { messageId: inserted.id },
              createdAt: parsed.now,
            })),
          )
          .onConflictDoNothing({ target: userNotifications.dedupeKey })
          .returning({ id: userNotifications.id });
        recipientCount += rows.length;
      }
    }

    await tx.insert(auditLog).values({
      actorId: actor.id,
      action: "admin_message.sent",
      target: inserted.id,
      meta: {
        audience: parsed.audience,
        targetUserId: target?.id ?? null,
        recipientCount,
        bodyLength: parsed.body.length,
        actorLogin: actor.login,
      },
    });

    return {
      kind: "sent" as const,
      recipientCount,
      message: {
        id: inserted.id,
        audience: parsed.audience,
        body: parsed.body,
        senderLogin: actor.login,
        targetLogin: target?.login ?? null,
        createdAt: inserted.createdAt,
      },
    };
  });
}

const listAdminMessagesSchema = z
  .object({ limit: z.number().int().min(1).max(100).default(20) })
  .strict();
export type ListAdminMessagesInput = z.input<typeof listAdminMessagesSchema>;

const senders = alias(users, "admin_message_sender");
const targets = alias(users, "admin_message_target");

/** Newest admin messages with sender and (for DMs) target GitHub login. */
export async function listAdminMessages(
  db: Database,
  input: ListAdminMessagesInput = {},
): Promise<AdminMessageRecord[]> {
  const parsed = parseInput(listAdminMessagesSchema, input);
  const rows = await db
    .select({
      id: adminMessages.id,
      audience: adminMessages.audience,
      body: adminMessages.body,
      createdAt: adminMessages.createdAt,
      senderLogin: senders.login,
      targetLogin: targets.login,
    })
    .from(adminMessages)
    .innerJoin(senders, eq(adminMessages.sentBy, senders.id))
    .leftJoin(targets, eq(adminMessages.targetUserId, targets.id))
    .orderBy(desc(adminMessages.createdAt), desc(adminMessages.id))
    .limit(parsed.limit);
  return rows.map((row) => ({
    id: row.id,
    audience: row.audience,
    body: row.body,
    senderLogin: row.senderLogin,
    targetLogin: row.targetLogin ?? null,
    createdAt: row.createdAt,
  }));
}
