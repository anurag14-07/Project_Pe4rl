import { type AdminUserRecord, type Database, revokeUserSessions } from "@osquest/db";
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
 * Admin user/session mutation HTTP boundary: same-origin JSON POST only, zod
 * validation of the revoke-sessions action. Only allow-listed stored admins
 * reach execution; the DB helper re-checks the stored role, rejects
 * self-revocation, deletes target session rows and audits every real change.
 * Session tokens are never read, returned or logged.
 */

export const ADMIN_USERS_MAX_BODY_BYTES = 8192;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidSchema = z.string().regex(UUID_PATTERN, "must be a UUID");
const reasonSchema = z.string().trim().max(500).optional();

export type AdminUserRequestError = MutationRequestError;
export type AdminUserRequestCheck = MutationRequestCheck;
export type AdminUserRequestInput = MutationRequestInput;
export type { ReadJsonBodyResult };

export const validateAdminUserMutation = validateSameOriginJsonMutation;

export function readAdminUserJsonBody(
  request: Request,
  maxBytes: number = ADMIN_USERS_MAX_BODY_BYTES,
): Promise<ReadJsonBodyResult> {
  return readBoundedJsonBody(request, maxBytes);
}

const revokeSessionsSchema = z
  .object({
    action: z.literal("revoke_sessions"),
    userId: uuidSchema,
    reason: reasonSchema,
  })
  .strict();

export type AdminUserAction = {
  readonly action: "revoke_sessions";
  readonly userId: string;
  readonly reason?: string;
};

export type ParseAdminUserActionResult =
  | { readonly ok: true; readonly action: AdminUserAction }
  | { readonly ok: false; readonly fields: readonly string[]; readonly message?: string };

export function parseAdminUserAction(input: unknown): ParseAdminUserActionResult {
  const parsed = revokeSessionsSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues;
    const message = issues[0]?.message;
    return {
      ok: false,
      fields: [...new Set(issues.map((issue) => issue.path.join(".") || "(root)"))],
      ...(message !== undefined && message.length > 0 ? { message } : {}),
    };
  }
  const reason = parsed.data.reason?.trim();
  return {
    ok: true,
    action: {
      action: "revoke_sessions",
      userId: parsed.data.userId,
      ...(reason !== undefined && reason.length > 0 ? { reason } : {}),
    },
  };
}

export interface AdminUserSuccessBody {
  readonly ok: true;
  readonly kind: "revoked" | "already";
  readonly revokedCount: number;
  readonly user: AdminUserRecord;
}

export interface AdminUserErrorBody {
  readonly ok: false;
  readonly error: string;
  readonly message?: string;
}

export interface AdminUserOutcome {
  readonly status: number;
  readonly body: AdminUserSuccessBody | AdminUserErrorBody;
}

export interface ExecuteAdminUserActionInput {
  readonly db: Database;
  readonly action: AdminUserAction;
  readonly actorId: string;
  readonly now: Date;
}

function failure(status: number, error: string, message?: string): AdminUserOutcome {
  return {
    status,
    body: { ok: false, error, ...(message !== undefined ? { message } : {}) },
  };
}

export async function executeAdminUserAction({
  db,
  action,
  actorId,
  now,
}: ExecuteAdminUserActionInput): Promise<AdminUserOutcome> {
  const result = await revokeUserSessions(db, {
    actorId,
    targetUserId: action.userId,
    ...(action.reason !== undefined ? { reason: action.reason } : {}),
    now,
  });
  switch (result.kind) {
    case "revoked":
    case "already":
      return {
        status: 200,
        body: {
          ok: true,
          kind: result.kind,
          revokedCount: result.kind === "revoked" ? result.revokedCount : 0,
          user: result.user,
        },
      };
    case "actor_not_found":
      return failure(401, "unauthenticated", "Your session is no longer valid. Sign in again.");
    case "actor_forbidden":
      return failure(403, "forbidden", "Only administrators can manage user sessions.");
    case "target_not_found":
      return failure(404, "target_not_found", "User not found.");
    case "cannot_revoke_self":
      return failure(
        400,
        "cannot_revoke_self",
        "You cannot sign out your own sessions from here. Use Sign out instead.",
      );
  }
}
