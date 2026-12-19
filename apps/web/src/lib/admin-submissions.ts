import {
  approveSubmission,
  type Database,
  rejectSubmission,
  type SubmissionRecord,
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
 * Curator submission review HTTP boundary: CSRF/origin validation, bounded
 * JSON body, strict zod validation of the approve/reject action union and
 * mapping of `@osquest/db` typed results. Approve/reject are POST-only; no
 * GitHub call happens here (approval enqueues the `repo_ingestion_queue`
 * outbox row consumed by the worker's `sync-repo` job).
 */

export const ADMIN_SUBMISSIONS_MAX_BODY_BYTES = 16_384;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidSchema = z.string().regex(UUID_PATTERN, "must be a UUID");
const MAX_REASON_LENGTH = 1000;
const MAX_SUMMARY_LENGTH = 10_000;

export type AdminSubmissionRequestError = MutationRequestError;
export type AdminSubmissionRequestCheck = MutationRequestCheck;
export type AdminSubmissionRequestInput = MutationRequestInput;
export type { ReadJsonBodyResult };

export const validateAdminSubmissionMutation = validateSameOriginJsonMutation;

export function readSubmissionJsonBody(
  request: Request,
  maxBytes: number = ADMIN_SUBMISSIONS_MAX_BODY_BYTES,
): Promise<ReadJsonBodyResult> {
  return readBoundedJsonBody(request, maxBytes);
}

export type AdminSubmissionAction =
  | {
      readonly action: "approve";
      readonly submissionId: string;
      readonly curatedSummary: string | null;
      readonly difficultyHint: "easy" | "medium" | "hard" | null;
      readonly difficultyHintIssueCount: number | null;
    }
  | {
      readonly action: "reject";
      readonly submissionId: string;
      readonly reason: string;
    };

export type ParseAdminSubmissionActionResult =
  | { readonly ok: true; readonly action: AdminSubmissionAction }
  | { readonly ok: false; readonly fields: readonly string[] };

const approveSchema = z
  .object({
    action: z.literal("approve"),
    submissionId: uuidSchema,
    curatedSummary: z.string().trim().max(MAX_SUMMARY_LENGTH).nullable().optional(),
    difficultyHint: z.enum(["easy", "medium", "hard"]).nullable().optional(),
    difficultyHintIssueCount: z.number().int().min(1).max(500).nullable().optional(),
  })
  .strict();

const rejectSchema = z
  .object({
    action: z.literal("reject"),
    submissionId: uuidSchema,
    reason: z
      .string({ error: "A rejection reason is required." })
      .trim()
      .min(1, "A rejection reason is required.")
      .max(MAX_REASON_LENGTH, `Keep the reason under ${MAX_REASON_LENGTH} characters.`),
  })
  .strict();

/** Validates `/api/admin/submissions` JSON against the approve/reject union. */
export function parseAdminSubmissionAction(input: unknown): ParseAdminSubmissionActionResult {
  const schema = z.discriminatedUnion("action", [approveSchema, rejectSchema]);
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      fields: [...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "(root)"))],
    };
  }
  const data = parsed.data;
  if (data.action === "reject") {
    return {
      ok: true,
      action: { action: "reject", submissionId: data.submissionId, reason: data.reason },
    };
  }
  const summary = data.curatedSummary === undefined ? null : data.curatedSummary;
  const hint = data.difficultyHint ?? null;
  return {
    ok: true,
    action: {
      action: "approve",
      submissionId: data.submissionId,
      curatedSummary: summary !== null && summary.length > 0 ? summary : null,
      difficultyHint: hint,
      difficultyHintIssueCount: hint === null ? null : (data.difficultyHintIssueCount ?? null),
    },
  };
}

export interface AdminSubmissionSuccessBody {
  readonly ok: true;
  readonly kind: "approved" | "rejected" | "already";
  readonly submission: SubmissionRecord;
  readonly repoId?: string;
  readonly outboxQueued?: boolean;
  readonly emailQueued?: boolean;
}

export interface AdminSubmissionErrorBody {
  readonly ok: false;
  readonly error: string;
  readonly message?: string;
}

export interface AdminSubmissionOutcome {
  readonly status: number;
  readonly body: AdminSubmissionSuccessBody | AdminSubmissionErrorBody;
}

export interface ExecuteAdminSubmissionInput {
  readonly db: Database;
  readonly action: AdminSubmissionAction;
  readonly actorId: string;
  readonly now: Date;
  readonly siteUrl: string;
}

function failure(status: number, error: string, message?: string): AdminSubmissionOutcome {
  return {
    status,
    body: { ok: false, error, ...(message !== undefined ? { message } : {}) },
  };
}

function actorFailure(kind: "actor_not_found" | "actor_forbidden"): AdminSubmissionOutcome {
  return kind === "actor_not_found"
    ? failure(401, "unauthenticated", "Your session is no longer valid. Sign in again.")
    : failure(403, "forbidden", "You do not have permission to review submissions.");
}

export async function executeAdminSubmissionAction({
  db,
  action,
  actorId,
  now,
  siteUrl,
}: ExecuteAdminSubmissionInput): Promise<AdminSubmissionOutcome> {
  if (action.action === "approve") {
    const result = await approveSubmission(db, {
      submissionId: action.submissionId,
      actorId,
      now,
      siteUrl,
      curatedSummary: action.curatedSummary,
      difficultyHint: action.difficultyHint,
      difficultyHintIssueCount: action.difficultyHintIssueCount,
    });
    switch (result.kind) {
      case "approved":
        return {
          status: 200,
          body: {
            ok: true,
            kind: "approved",
            submission: result.submission,
            repoId: result.repoId,
            outboxQueued: true,
            emailQueued: result.emailQueued,
          },
        };
      case "already":
        return {
          status: 200,
          body: {
            ok: true,
            kind: "already",
            submission: result.submission,
            ...(result.repoId !== null ? { repoId: result.repoId } : {}),
          },
        };
      case "not_found":
        return failure(404, "not_found", "Submission not found.");
      case "actor_not_found":
      case "actor_forbidden":
        return actorFailure(result.kind);
      case "conflict":
        return failure(409, "conflict", result.reason);
    }
  }

  const result = await rejectSubmission(db, {
    submissionId: action.submissionId,
    actorId,
    reason: action.reason,
    now,
    siteUrl,
  });
  switch (result.kind) {
    case "rejected":
      return {
        status: 200,
        body: {
          ok: true,
          kind: "rejected",
          submission: result.submission,
          emailQueued: result.emailQueued,
        },
      };
    case "already":
      return {
        status: 200,
        body: { ok: true, kind: "already", submission: result.submission },
      };
    case "not_found":
      return failure(404, "not_found", "Submission not found.");
    case "actor_not_found":
    case "actor_forbidden":
      return actorFailure(result.kind);
    case "conflict":
      return failure(409, "conflict", result.reason);
  }
}
