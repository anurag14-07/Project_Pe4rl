import {
  parseSubmissionRepoUrl,
  submissionPitchSchema,
  submissionProjectNameSchema,
  submissionWantedSupportSchema,
} from "@osquest/core";
import { createSubmission, type Database, type SubmissionRecord } from "@osquest/db";
import { z } from "zod";

/**
 * Submission HTTP boundary: strict zod validation of the JSON body, mapping of
 * `@osquest/db` typed results to HTTP outcomes. Database rows plus audit_log
 * stay the source of truth; no GitHub call happens on the web request path.
 */

export const SUBMISSION_MAX_BODY_BYTES = 12_288;

const submissionBodySchema = z
  .object({
    projectName: z.string(),
    repoUrl: z.string(),
    description: z.string(),
    wantedSupport: z.string(),
  })
  .strict();

export interface SubmissionAction {
  readonly projectName: string;
  readonly repoUrl: string;
  readonly pitch: string;
  readonly wantedSupport: string;
}

export type ParseSubmissionResult =
  | { readonly ok: true; readonly action: SubmissionAction }
  | {
      readonly ok: false;
      readonly fields: readonly string[];
      readonly message?: string;
    };

/**
 * Validates the My repo form JSON. Rejects extra keys and non-string fields,
 * then validates the project name (2-80), repository URL, description
 * (50-1500) and wanted support (10-1000) with specific user-facing messages.
 */
export function parseSubmissionRequest(input: unknown): ParseSubmissionResult {
  const shape = submissionBodySchema.safeParse(input);
  if (!shape.success) {
    const fields = [
      ...new Set(shape.error.issues.map((issue) => issue.path.join(".") || "(root)")),
    ];
    return { ok: false, fields };
  }

  const projectName = submissionProjectNameSchema.safeParse(shape.data.projectName);
  if (!projectName.success) {
    const message = projectName.error.issues[0]?.message ?? "Enter a project name.";
    return { ok: false, fields: ["projectName"], message };
  }

  const url = parseSubmissionRepoUrl({ url: shape.data.repoUrl });
  if (!url.ok) {
    return { ok: false, fields: ["repoUrl"], message: url.error };
  }

  const pitch = submissionPitchSchema.safeParse(shape.data.description);
  if (!pitch.success) {
    const message = pitch.error.issues[0]?.message ?? "Write a description for the repository.";
    return { ok: false, fields: ["description"], message };
  }

  const wantedSupport = submissionWantedSupportSchema.safeParse(shape.data.wantedSupport);
  if (!wantedSupport.success) {
    const message = wantedSupport.error.issues[0]?.message ?? "Tell us what you want from MUGEN.";
    return { ok: false, fields: ["wantedSupport"], message };
  }

  return {
    ok: true,
    action: {
      projectName: projectName.data,
      repoUrl: url.value.normalizedUrl,
      pitch: pitch.data,
      wantedSupport: wantedSupport.data,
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
    projectName: action.projectName,
    wantedSupport: action.wantedSupport,
    submitterDeclaredMaintainer: false,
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
    case "not_owner":
      return {
        status: 403,
        body: { ok: false, error: "not_owner", message: result.message },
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
          message: "This repository is already listed on MUGEN.",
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
