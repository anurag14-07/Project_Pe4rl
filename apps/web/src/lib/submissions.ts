import { parseSubmissionRepoUrl, submissionPitchSchema } from "@osquest/core";
import { createSubmission, type Database, type SubmissionRecord } from "@osquest/db";
import { z } from "zod";

/**
 * Submission HTTP boundary: strict zod validation of the JSON body, mapping of
 * `@osquest/db` typed results to HTTP outcomes. Database rows plus audit_log
 * stay the source of truth; no GitHub call happens on the web request path.
 */

export const SUBMISSION_MAX_BODY_BYTES = 8192;

const submissionBodySchema = z
  .object({
    repoUrl: z.string(),
    pitch: z.string(),
    submitterDeclaredMaintainer: z.boolean().optional().default(false),
  })
  .strict();

export interface SubmissionAction {
  readonly repoUrl: string;
  readonly pitch: string;
  readonly submitterDeclaredMaintainer: boolean;
}

export type ParseSubmissionResult =
  | { readonly ok: true; readonly action: SubmissionAction }
  | {
      readonly ok: false;
      readonly fields: readonly string[];
      readonly message?: string;
    };

/**
 * Validates the submission form JSON. Rejects extra keys, non-string fields,
 * invalid repository URLs and pitches outside 50-1500 characters with a
 * specific user-facing message.
 */
export function parseSubmissionRequest(input: unknown): ParseSubmissionResult {
  const shape = submissionBodySchema.safeParse(input);
  if (!shape.success) {
    const fields = [
      ...new Set(shape.error.issues.map((issue) => issue.path.join(".") || "(root)")),
    ];
    return { ok: false, fields };
  }
  const url = parseSubmissionRepoUrl({ url: shape.data.repoUrl });
  if (!url.ok) {
    return { ok: false, fields: ["repoUrl"], message: url.error };
  }
  const pitch = submissionPitchSchema.safeParse(shape.data.pitch);
  if (!pitch.success) {
    const message = pitch.error.issues[0]?.message ?? "Write a pitch for the repository.";
    return { ok: false, fields: ["pitch"], message };
  }
  return {
    ok: true,
    action: {
      repoUrl: url.value.normalizedUrl,
      pitch: pitch.data,
      submitterDeclaredMaintainer: shape.data.submitterDeclaredMaintainer,
    },
  };
}

export interface SubmissionSuccessBody {
  readonly ok: true;
  readonly kind: "created";
  readonly submission: SubmissionRecord;
}

export interface SubmissionErrorBody {
  readonly ok: false;
  readonly error: string;
  readonly message?: string;
  readonly limit?: "pending_limit" | "daily_limit";
}

export interface SubmitOutcome {
  readonly status: number;
  readonly body: SubmissionSuccessBody | SubmissionErrorBody;
}

export interface ExecuteSubmissionInput {
  readonly db: Database;
  readonly actorId: string;
  readonly action: SubmissionAction;
  readonly now: Date;
}

/** Persists the queued pending submission and maps typed DB results to HTTP. */
export async function executeSubmissionAction({
  db,
  actorId,
  action,
  now,
}: ExecuteSubmissionInput): Promise<SubmitOutcome> {
  const result = await createSubmission(db, {
    userId: actorId,
    repoUrl: action.repoUrl,
    pitch: action.pitch,
    submitterDeclaredMaintainer: action.submitterDeclaredMaintainer,
    now,
  });
  switch (result.kind) {
    case "created":
      return {
        status: 201,
        body: { ok: true, kind: "created", submission: result.submission },
      };
    case "invalid_repo_url":
      return {
        status: 400,
        body: { ok: false, error: "invalid_repo_url", message: result.error },
      };
    case "already_pending":
      return {
        status: 409,
        body: {
          ok: false,
          error: "already_pending",
          message: "This repository already has a pending submission.",
        },
      };
    case "already_listed":
      return {
        status: 409,
        body: {
          ok: false,
          error: "already_listed",
          message: "This repository is already listed on OSQuest.",
        },
      };
    case "limit_reached":
      return {
        status: 429,
        body: {
          ok: false,
          error: "limit_reached",
          limit: result.limit,
          message:
            result.limit === "pending_limit"
              ? "You already have 3 pending submissions. Wait for a curator decision before submitting another."
              : "You have reached the limit of 10 submissions in 24 hours.",
        },
      };
    case "user_not_found":
      return {
        status: 401,
        body: {
          ok: false,
          error: "unauthenticated",
          message: "Your session is no longer valid. Sign in again.",
        },
      };
    case "user_banned":
      return {
        status: 403,
        body: {
          ok: false,
          error: "banned",
          message: "Submissions are unavailable for this account.",
        },
      };
  }
}
