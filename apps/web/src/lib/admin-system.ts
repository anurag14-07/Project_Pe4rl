import {
  type AdminUserRecord,
  banUser,
  type Database,
  findUserByLogin,
  setUserRole,
  unbanUser,
} from "@osquest/db";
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
 * Admin system mutation HTTP boundary: same-origin JSON POST only, zod
 * validation of ban/unban/set-role actions; only allow-listed stored admins
 * reach execution (the DB helpers re-check the stored role and audit every
 * change). Reviewers and normal users receive 403.
 */

export const ADMIN_SYSTEM_MAX_BODY_BYTES = 8192;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidSchema = z.string().regex(UUID_PATTERN, "must be a UUID");
const reasonSchema = z.string().trim().max(500).optional();

export type AdminSystemRequestError = MutationRequestError;
export type AdminSystemRequestCheck = MutationRequestCheck;
export type AdminSystemRequestInput = MutationRequestInput;
export type { ReadJsonBodyResult };

export const validateAdminSystemMutation = validateSameOriginJsonMutation;

export function readSystemJsonBody(
  request: Request,
  maxBytes: number = ADMIN_SYSTEM_MAX_BODY_BYTES,
): Promise<ReadJsonBodyResult> {
  return readBoundedJsonBody(request, maxBytes);
}

const roleSchema = z.enum(["user", "reviewer", "admin"]);

const banSchema = z
  .object({
    action: z.literal("ban"),
    userId: uuidSchema,
    reason: reasonSchema,
  })
  .strict();

const unbanSchema = z
  .object({
    action: z.literal("unban"),
    userId: uuidSchema,
    reason: reasonSchema,
  })
  .strict();

const setRoleSchema = z
  .object({
    action: z.literal("set_role"),
    role: roleSchema,
    userId: uuidSchema.optional(),
    login: z.string().trim().min(1).max(100).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasUserId = value.userId !== undefined;
    const hasLogin = value.login !== undefined && value.login.length > 0;
    if (hasUserId === hasLogin) {
      ctx.addIssue({
        code: "custom",
        path: ["userId"],
        message: "Provide exactly one of userId or login",
      });
    }
  });

export type AdminSystemAction =
  | { readonly action: "ban"; readonly userId: string; readonly reason?: string }
  | { readonly action: "unban"; readonly userId: string; readonly reason?: string }
  | {
      readonly action: "set_role";
      readonly role: "user" | "reviewer" | "admin";
      readonly userId?: string;
      readonly login?: string;
    };

export type ParseAdminSystemActionResult =
  | { readonly ok: true; readonly action: AdminSystemAction }
  | { readonly ok: false; readonly fields: readonly string[] };

export function parseAdminSystemAction(input: unknown): ParseAdminSystemActionResult {
  const schema = z.discriminatedUnion("action", [banSchema, unbanSchema, setRoleSchema]);
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      fields: [...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "(root)"))],
    };
  }
  const data = parsed.data;
  if (data.action === "ban") {
    const reason = data.reason?.trim();
    return {
      ok: true,
      action: {
        action: "ban",
        userId: data.userId,
        ...(reason !== undefined && reason.length > 0 ? { reason } : {}),
      },
    };
  }
  if (data.action === "unban") {
    const reason = data.reason?.trim();
    return {
      ok: true,
      action: {
        action: "unban",
        userId: data.userId,
        ...(reason !== undefined && reason.length > 0 ? { reason } : {}),
      },
    };
  }
  return {
    ok: true,
    action: {
      action: "set_role",
      role: data.role,
      ...(data.userId !== undefined ? { userId: data.userId } : {}),
      ...(data.login !== undefined ? { login: data.login } : {}),
    },
  };
}

export interface AdminSystemSuccessBody {
  readonly ok: true;
  readonly kind: "banned" | "unbanned" | "updated" | "already";
  readonly user: AdminUserRecord;
  readonly previousRole?: "user" | "reviewer" | "admin";
}

export interface AdminSystemErrorBody {
  readonly ok: false;
  readonly error: string;
  readonly message?: string;
}

export interface AdminSystemOutcome {
  readonly status: number;
  readonly body: AdminSystemSuccessBody | AdminSystemErrorBody;
}

export interface ExecuteAdminSystemInput {
  readonly db: Database;
  readonly action: AdminSystemAction;
  readonly actorId: string;
  readonly now: Date;
}

function failure(status: number, error: string, message?: string): AdminSystemOutcome {
  return {
    status,
    body: { ok: false, error, ...(message !== undefined ? { message } : {}) },
  };
}

function actorFailure(kind: "actor_not_found" | "actor_forbidden"): AdminSystemOutcome {
  return kind === "actor_not_found"
    ? failure(401, "unauthenticated", "Your session is no longer valid. Sign in again.")
    : failure(403, "forbidden", "Only administrators can manage users.");
}

function mapTargetError(
  kind: "target_not_found" | "cannot_target_self" | "cannot_modify_self",
): AdminSystemOutcome {
  switch (kind) {
    case "target_not_found":
      return failure(404, "target_not_found", "User not found.");
    case "cannot_target_self":
      return failure(400, "cannot_target_self", "You cannot ban or unban yourself.");
    case "cannot_modify_self":
      return failure(400, "cannot_modify_self", "You cannot change your own role.");
  }
}

export async function executeAdminSystemAction({
  db,
  action,
  actorId,
  now,
}: ExecuteAdminSystemInput): Promise<AdminSystemOutcome> {
  if (action.action === "ban") {
    const result = await banUser(db, {
      actorId,
      targetUserId: action.userId,
      ...(action.reason !== undefined ? { reason: action.reason } : {}),
      now,
    });
    switch (result.kind) {
      case "banned":
      case "already":
        return { status: 200, body: { ok: true, kind: result.kind, user: result.user } };
      case "actor_not_found":
      case "actor_forbidden":
        return actorFailure(result.kind);
      case "target_not_found":
      case "cannot_target_self":
        return mapTargetError(result.kind);
    }
  }

  if (action.action === "unban") {
    const result = await unbanUser(db, {
      actorId,
      targetUserId: action.userId,
      ...(action.reason !== undefined ? { reason: action.reason } : {}),
      now,
    });
    switch (result.kind) {
      case "unbanned":
      case "already":
        return { status: 200, body: { ok: true, kind: result.kind, user: result.user } };
      case "actor_not_found":
      case "actor_forbidden":
        return actorFailure(result.kind);
      case "target_not_found":
        return mapTargetError(result.kind);
    }
  }

  let targetUserId = action.userId;
  if (targetUserId === undefined) {
    if (action.login === undefined) {
      return failure(400, "invalid_body", "Provide a userId or login.");
    }
    const found = await findUserByLogin(db, { login: action.login });
    if (found === null) {
      return failure(404, "target_not_found", "User not found.");
    }
    targetUserId = found.id;
  }
  const result = await setUserRole(db, {
    actorId,
    targetUserId,
    role: action.role,
    now,
  });
  switch (result.kind) {
    case "updated":
      return {
        status: 200,
        body: {
          ok: true,
          kind: "updated",
          user: result.user,
          previousRole: result.previousRole,
        },
      };
    case "already":
      return { status: 200, body: { ok: true, kind: "already", user: result.user } };
    case "actor_not_found":
    case "actor_forbidden":
      return actorFailure(result.kind);
    case "target_not_found":
    case "cannot_modify_self":
      return mapTargetError(result.kind);
  }
}
