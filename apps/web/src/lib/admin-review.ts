import {
  approveRepo,
  type Database,
  deferRepo,
  dismissRepo,
  overrideRepo,
  type RepoReviewRecord,
} from "@osquest/db";
import { z } from "zod";
import {
  DEFAULT_MAX_JSON_BODY_BYTES,
  type MutationRequestCheck,
  type MutationRequestError,
  type MutationRequestInput,
  type ReadJsonBodyResult,
  readBoundedJsonBody,
  validateSameOriginJsonMutation,
} from "./http-boundary";

/**
 * Admin review HTTP boundary: CSRF/origin checks, body limits, zod validation
 * of the action union and mapping of `@osquest/db` typed results to statuses.
 * Pure helpers are exported for unit tests; only `executeAdminReviewAction`
 * touches the database (through the typed query helpers).
 */

export const ADMIN_REVIEW_MAX_BODY_BYTES = DEFAULT_MAX_JSON_BODY_BYTES;
const MAX_REASON_LENGTH = 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidSchema = z.string().regex(UUID_PATTERN, "must be a UUID");
const reasonSchema = z.string().trim().min(1).max(MAX_REASON_LENGTH);

// ---------------------------------------------------------------------------
// Request boundary (CSRF, content type, body size)
// ---------------------------------------------------------------------------

export type AdminMutationRequestError = MutationRequestError;
export type AdminMutationRequestCheck = MutationRequestCheck;
export type AdminMutationRequestInput = MutationRequestInput;
export type { ReadJsonBodyResult };

export const validateAdminMutationRequest = validateSameOriginJsonMutation;

export function readJsonBody(
  request: Request,
  maxBytes: number = ADMIN_REVIEW_MAX_BODY_BYTES,
): Promise<ReadJsonBodyResult> {
  return readBoundedJsonBody(request, maxBytes);
}

// ---------------------------------------------------------------------------
// Action validation
// ---------------------------------------------------------------------------

export type AdminReviewAction =
  | { readonly action: "approve"; readonly repoId: string; readonly reason?: string }
  | { readonly action: "dismiss"; readonly repoId: string; readonly reason: string }
  | {
      readonly action: "defer";
      readonly repoId: string;
      readonly reason: string;
      readonly deferUntil: string;
    }
  | {
      readonly action: "override";
      readonly repoId: string;
      readonly decision: "approved" | "dismissed";
      readonly reason: string;
    };

export type ParseAdminReviewActionResult =
  | { readonly ok: true; readonly action: AdminReviewAction }
  | { readonly ok: false; readonly fields: readonly string[] };

/**
 * Validates the JSON body for `/api/admin/review` against the discriminated
 * action union. `now` is injected so "deferUntil must be in the future" is
 * deterministic in tests and matches the database helper's check.
 */
export function parseAdminReviewAction(
  input: unknown,
  now: Date = new Date(),
): ParseAdminReviewActionResult {
  const approveSchema = z
    .object({
      action: z.literal("approve"),
      repoId: uuidSchema,
      reason: z.string().trim().max(MAX_REASON_LENGTH).optional(),
    })
    .strict();
  const dismissSchema = z
    .object({
      action: z.literal("dismiss"),
      repoId: uuidSchema,
      reason: reasonSchema,
    })
    .strict();
  const deferSchema = z
    .object({
      action: z.literal("defer"),
      repoId: uuidSchema,
      reason: reasonSchema,
      deferUntil: z.iso
        .datetime({ offset: true })
        .refine((value) => Date.parse(value) > now.getTime(), "deferUntil must be in the future"),
    })
    .strict();
  const overrideSchema = z
    .object({
      action: z.literal("override"),
      repoId: uuidSchema,
      decision: z.enum(["approved", "dismissed"]),
      reason: reasonSchema,
    })
    .strict();

  const schema = z.discriminatedUnion("action", [
    approveSchema,
    dismissSchema,
    deferSchema,
    overrideSchema,
  ]);
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const fields = [
      ...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "(root)")),
    ];
    return { ok: false, fields };
  }
  const data = parsed.data;
  if (data.action === "approve") {
    return {
      ok: true,
      action: {
        action: "approve",
        repoId: data.repoId,
        ...(data.reason !== undefined && data.reason.length > 0 ? { reason: data.reason } : {}),
      },
    };
  }
  if (data.action === "dismiss") {
    return { ok: true, action: { action: "dismiss", repoId: data.repoId, reason: data.reason } };
  }
  if (data.action === "defer") {
    return {
      ok: true,
      action: {
        action: "defer",
        repoId: data.repoId,
        reason: data.reason,
        deferUntil: new Date(data.deferUntil).toISOString(),
      },
    };
  }
  return {
    ok: true,
    action: {
      action: "override",
      repoId: data.repoId,
      decision: data.decision,
      reason: data.reason,
    },
  };
}

// ---------------------------------------------------------------------------
// Execution + HTTP result mapping
// ---------------------------------------------------------------------------

export type AdminReviewKind = "approved" | "dismissed" | "deferred" | "overridden" | "already";

export interface AdminReviewSuccessBody {
  readonly ok: true;
  readonly kind: AdminReviewKind;
  readonly repo: RepoReviewRecord;
  readonly outboxQueued?: boolean;
}

export interface AdminReviewErrorBody {
  readonly ok: false;
  readonly error: string;
  readonly message?: string;
}

export interface AdminReviewOutcome {
  readonly status: number;
  readonly body: AdminReviewSuccessBody | AdminReviewErrorBody;
}

export interface ExecuteAdminReviewInput {
  readonly db: Database;
  readonly action: AdminReviewAction;
  readonly actorId: string;
  readonly now: Date;
}

function success(
  kind: AdminReviewKind,
  repo: RepoReviewRecord,
  options: { readonly outboxQueued?: boolean } = {},
): AdminReviewOutcome {
  return {
    status: 200,
    body: {
      ok: true,
      kind,
      repo,
      ...(options.outboxQueued !== undefined ? { outboxQueued: options.outboxQueued } : {}),
    },
  };
}

function failure(status: number, error: string, message?: string): AdminReviewOutcome {
  return {
    status,
    body: { ok: false, error, ...(message !== undefined ? { message } : {}) },
  };
}

function actorFailure(kind: "actor_not_found" | "actor_forbidden"): AdminReviewOutcome {
  return kind === "actor_not_found"
    ? failure(401, "unauthenticated", "Your session is no longer valid. Sign in again.")
    : failure(403, "forbidden", "You do not have permission to review repositories.");
}

export async function executeAdminReviewAction({
  db,
  action,
  actorId,
  now,
}: ExecuteAdminReviewInput): Promise<AdminReviewOutcome> {
  if (action.action === "approve") {
    const result = await approveRepo(db, {
      repoId: action.repoId,
      actorId,
      now,
      ...(action.reason !== undefined ? { reason: action.reason } : {}),
    });
    switch (result.kind) {
      case "approved":
        return success("approved", result.repo, { outboxQueued: true });
      case "already":
        return success("already", result.repo);
      case "not_found":
        return failure(404, "not_found", "Repository not found.");
      case "actor_not_found":
      case "actor_forbidden":
        return actorFailure(result.kind);
      case "dismissed_requires_override":
        return failure(
          409,
          "dismissed_requires_override",
          "This repository was dismissed. Use override with a reason to approve it.",
        );
      case "removed":
        return failure(409, "removed", "Removed repositories cannot be approved.");
    }
  }

  if (action.action === "dismiss") {
    const result = await dismissRepo(db, {
      repoId: action.repoId,
      actorId,
      reason: action.reason,
      now,
    });
    switch (result.kind) {
      case "dismissed":
        return success("dismissed", result.repo);
      case "already":
        return success("already", result.repo);
      case "not_found":
        return failure(404, "not_found", "Repository not found.");
      case "actor_not_found":
      case "actor_forbidden":
        return actorFailure(result.kind);
    }
  }

  if (action.action === "defer") {
    const result = await deferRepo(db, {
      repoId: action.repoId,
      actorId,
      reason: action.reason,
      deferUntil: new Date(action.deferUntil),
      now,
    });
    switch (result.kind) {
      case "deferred":
        return success("deferred", result.repo);
      case "already":
        return success("already", result.repo);
      case "not_found":
        return failure(404, "not_found", "Repository not found.");
      case "actor_not_found":
      case "actor_forbidden":
        return actorFailure(result.kind);
      case "conflict":
        return failure(409, "conflict", result.reason);
    }
  }

  const result = await overrideRepo(db, {
    repoId: action.repoId,
    actorId,
    decision: action.decision,
    reason: action.reason,
    now,
  });
  switch (result.kind) {
    case "overridden":
      return success("overridden", result.repo, { outboxQueued: result.outboxQueued });
    case "already":
      return success("already", result.repo);
    case "not_found":
      return failure(404, "not_found", "Repository not found.");
    case "actor_not_found":
    case "actor_forbidden":
      return actorFailure(result.kind);
    case "removed":
      return failure(409, "removed", "Removed repositories cannot be approved.");
  }
}
