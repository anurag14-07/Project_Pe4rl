import { adminMessageBodySchema } from "@osquest/core";
import { type AdminMessageRecord, type Database, sendAdminMessage } from "@osquest/db";
import { z } from "zod";
import {
  type MutationRequestCheck,
  type MutationRequestError,
  type MutationRequestInput,
  type ReadJsonBodyResult,
  readBoundedJsonBody,
  validateSameOriginJsonMutation,
} from "./http-boundary";

/**
 * Admin messages HTTP boundary.
 *
 * Broadcast ("all") or direct message ("user") to one GitHub login. The
 * database fan-out creates in-app notifications in one transaction, and the
 * web route never calls GitHub.
 */

export const ADMIN_MESSAGES_MAX_BODY_BYTES = 16_384;

export type AdminMessageRequestError = MutationRequestError;
export type AdminMessageRequestCheck = MutationRequestCheck;
export type AdminMessageRequestInput = MutationRequestInput;
export type { ReadJsonBodyResult };

export const validateAdminMessageMutation = validateSameOriginJsonMutation;

export function readAdminMessageJsonBody(
  request: Request,
  maxBytes: number = ADMIN_MESSAGES_MAX_BODY_BYTES,
): Promise<ReadJsonBodyResult> {
  return readBoundedJsonBody(request, maxBytes);
}

const githubLoginPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;

const targetLoginSchema = z
  .string({ error: "Enter the GitHub username to message." })
  .trim()
  .min(1, "Enter the GitHub username to message.")
  .max(39, "GitHub usernames are at most 39 characters.")
  .regex(githubLoginPattern, "Enter a valid GitHub username.");

const broadcastSchema = z
  .object({
    audience: z.literal("all"),
    body: adminMessageBodySchema,
  })
  .strict();

const directMessageSchema = z
  .object({
    audience: z.literal("user"),
    targetLogin: targetLoginSchema,
    body: adminMessageBodySchema,
  })
  .strict();

const adminMessageActionSchema = z.discriminatedUnion("audience", [
  broadcastSchema,
  directMessageSchema,
]);

export type AdminMessageAction =
  | { readonly audience: "all"; readonly body: string }
  | { readonly audience: "user"; readonly targetLogin: string; readonly body: string };

export type ParseAdminMessageActionResult =
  | { readonly ok: true; readonly action: AdminMessageAction }
  | { readonly ok: false; readonly fields: readonly string[]; readonly message?: string };

/** Validates `/api/admin/messages` JSON: audience, optional target login and 5-2000 char body. */
export function parseAdminMessageAction(input: unknown): ParseAdminMessageActionResult {
  const parsed = adminMessageActionSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues;
    const message = issues[0]?.message;
    return {
      ok: false,
      fields: [...new Set(issues.map((issue) => issue.path.join(".") || "(root)"))],
      ...(message !== undefined && message.length > 0 ? { message } : {}),
    };
  }
  if (parsed.data.audience === "user") {
    return {
      ok: true,
      action: {
        audience: "user",
        targetLogin: parsed.data.targetLogin,
        body: parsed.data.body,
      },
    };
  }
  return { ok: true, action: { audience: "all", body: parsed.data.body } };
}

export interface AdminMessageSummary {
  readonly id: string;
  readonly audience: "all" | "user";
  readonly body: string;
  readonly senderLogin: string;
  readonly targetLogin: string | null;
  readonly createdAt: string;
}

export function toAdminMessageSummary(record: AdminMessageRecord): AdminMessageSummary {
  return {
    id: record.id,
    audience: record.audience,
    body: record.body,
    senderLogin: record.senderLogin,
    targetLogin: record.targetLogin,
    createdAt: record.createdAt.toISOString(),
  };
}

export interface AdminMessageSuccessBody {
  readonly ok: true;
  readonly kind: "sent";
  readonly message: AdminMessageSummary;
  readonly recipientCount: number;
}

export interface AdminMessageErrorBody {
  readonly ok: false;
  readonly error: string;
  readonly message?: string;
}

export type AdminMessageOutcome =
  | { readonly status: 200; readonly body: AdminMessageSuccessBody }
  | { readonly status: 401 | 403 | 404; readonly body: AdminMessageErrorBody };

export interface ExecuteAdminMessageInput {
  readonly db: Database;
  readonly action: AdminMessageAction;
  readonly actorId: string;
  readonly now: Date;
}

export async function executeAdminMessageAction({
  db,
  action,
  actorId,
  now,
}: ExecuteAdminMessageInput): Promise<AdminMessageOutcome> {
  const result = await sendAdminMessage(db, {
    actorId,
    audience: action.audience,
    ...(action.audience === "user" ? { targetLogin: action.targetLogin } : {}),
    body: action.body,
    now,
  });
  switch (result.kind) {
    case "sent":
      return {
        status: 200,
        body: {
          ok: true,
          kind: "sent",
          message: toAdminMessageSummary(result.message),
          recipientCount: result.recipientCount,
        },
      };
    case "actor_not_found":
      return {
        status: 401,
        body: {
          ok: false,
          error: "unauthenticated",
          message: "Your session is no longer valid. Sign in again.",
        },
      };
    case "actor_forbidden":
      return {
        status: 403,
        body: {
          ok: false,
          error: "forbidden",
          message: "Only administrators can send messages.",
        },
      };
    case "target_not_found":
      return {
        status: 404,
        body: {
          ok: false,
          error: "target_not_found",
          message: `No active MUGEN member found with GitHub username @${result.login}.`,
        },
      };
  }
}
