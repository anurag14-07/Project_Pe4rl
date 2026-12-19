import {
  type EmailEvent,
  emailEventSchema,
  MIN_SUBMISSION_OPEN_ISSUES,
  parseSubmissionRepoUrl,
  renderSubmissionDecisionEmail,
  SUBMISSION_GATES,
  type SubmissionGateResult,
  type SubmissionRepoFacts,
  submissionPitchSchema,
  submissionRepoFactsSchema,
} from "@osquest/core";
import { and, asc, desc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import {
  auditLog,
  emailDeliveries,
  repoIngestionQueue,
  repos,
  submissions,
  users,
} from "../schema";
import { decodeCursor, encodeCursor, parseInput, QueryInputError, UUID_REGEX } from "./cursor";
import type { Page } from "./repos";

/**
 * Submission and curator decision persistence.
 *
 * GitHub facts are fetched only by the worker (`check-submissions`), stored
 * once on the submission and evaluated with pure `@osquest/core` gates. A
 * submission stays `pending` with `check_state = 'queued'` until that check
 * completes; approval requires `check_state = 'checked'`.
 *
 * Every transition locks its row(s) in one transaction, writes an audit_log
 * entry and durably queues notification emails in `email_deliveries` using
 * `submission:<id>:<event>` idempotency keys. Repeated approve calls are
 * idempotent (`kind: "already"`) and never duplicate the repo, outbox row or
 * email. Manual difficulty hints are stored in `repos.discovery_evidence` and
 * applied to the first issues by the worker's `sync-issues` job.
 */

const uuidSchema = z.string().regex(UUID_REGEX, "must be a UUID");
const validDateSchema = z
  .date()
  .refine((value) => !Number.isNaN(value.getTime()), "must be a valid Date");
const reasonSchema = z.string().trim().min(1, "a reason is required").max(1000);
const curatedSummarySchema = z.string().trim().max(10_000).nullable().optional();
const difficultyHintSchema = z.enum(["easy", "medium", "hard"]).nullable().optional();
const difficultyHintCountSchema = z.number().int().min(1).max(500).nullable().optional();

export type SubmissionStatus = "pending" | "approved" | "rejected" | "auto_rejected";
export type SubmissionCheckState = "queued" | "checking" | "checked" | "failed";

export interface SubmissionRecord {
  readonly id: string;
  readonly submittedBy: string;
  readonly repoUrl: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly pitch: string;
  readonly submitterIsOwner: boolean | null;
  readonly submitterDeclaredMaintainer: boolean;
  readonly status: SubmissionStatus;
  readonly checkState: SubmissionCheckState;
  readonly facts: SubmissionRepoFacts | null;
  readonly gates: readonly SubmissionGateResult[];
  readonly checkedAt: Date | null;
  readonly checkError: string | null;
  readonly rejectReason: string | null;
  readonly reviewedBy: string | null;
  readonly createdAt: Date;
  readonly reviewedAt: Date | null;
  readonly curatedSummary: string | null;
  readonly difficultyHint: "easy" | "medium" | "hard" | null;
  readonly difficultyHintIssueCount: number | null;
}

export interface SubmissionDetail extends SubmissionRecord {
  readonly submitterLogin: string;
}

export interface SubmissionCheckItem extends SubmissionRecord {
  readonly submitterLogin: string;
  readonly submitterEmail: string | null;
}

function parseStoredFacts(raw: Record<string, unknown>): SubmissionRepoFacts | null {
  const parsed = submissionRepoFactsSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function toSubmissionRecord(row: typeof submissions.$inferSelect): SubmissionRecord {
  const facts = parseStoredFacts(row.facts);
  const fullName = `${row.owner}/${row.name}`;
  return {
    id: row.id,
    submittedBy: row.submittedBy,
    repoUrl: row.repoUrl,
    owner: row.owner,
    name: row.name,
    fullName,
    pitch: row.pitch,
    submitterIsOwner: row.submitterIsOwner,
    submitterDeclaredMaintainer: row.submitterDeclaredMaintainer,
    status: row.status,
    checkState: row.checkState,
    facts,
    gates: row.gates,
    checkedAt: row.checkedAt,
    checkError: row.checkError,
    rejectReason: row.rejectReason,
    reviewedBy: row.reviewedBy,
    createdAt: row.createdAt,
    reviewedAt: row.reviewedAt,
    curatedSummary: row.curatedSummary,
    difficultyHint: row.difficultyHint,
    difficultyHintIssueCount: row.difficultyHintIssueCount,
  };
}

// ---------------------------------------------------------------------------
// Email outbox helper (used inside submission transactions)
// ---------------------------------------------------------------------------

const renderedEmailSchema = z
  .object({
    subject: z.string().min(1).max(500),
    html: z.string().min(1).max(200_000),
    text: z.string().min(1).max(200_000),
  })
  .strict();

const emailRecipientSchema = z.string().trim().min(3).max(320).email();

export interface SubmissionEmailEnqueue {
  readonly recipient: string;
  readonly event: EmailEvent;
  readonly rendered: {
    readonly subject: string;
    readonly html: string;
    readonly text: string;
  };
}

type DbTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function insertEmailDelivery(
  tx: DbTransaction,
  submissionId: string,
  input: SubmissionEmailEnqueue,
): Promise<boolean> {
  const event = emailEventSchema.parse(input.event);
  const rendered = renderedEmailSchema.parse(input.rendered);
  const recipient = emailRecipientSchema.safeParse(input.recipient);
  if (!recipient.success) return false;
  const inserted = await tx
    .insert(emailDeliveries)
    .values({
      key: `submission:${submissionId}:${event}`,
      kind: event,
      submissionId,
      recipient: recipient.data,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      status: "pending",
    })
    .onConflictDoNothing({ target: emailDeliveries.key })
    .returning({ id: emailDeliveries.id });
  return inserted.length > 0;
}

async function insertSubmissionAudit(
  tx: DbTransaction,
  input: {
    readonly actorId: string | null;
    readonly action: string;
    readonly target: string;
    readonly meta: Record<string, unknown>;
  },
): Promise<void> {
  await tx.insert(auditLog).values({
    actorId: input.actorId,
    action: input.action,
    target: input.target,
    meta: input.meta,
  });
}

// ---------------------------------------------------------------------------
// Create submission
// ---------------------------------------------------------------------------

const createSubmissionSchema = z
  .object({
    userId: uuidSchema,
    repoUrl: z.string().max(500),
    pitch: submissionPitchSchema,
    submitterDeclaredMaintainer: z.boolean().default(false),
    now: validDateSchema,
  })
  .strict();
export type CreateSubmissionInput = z.input<typeof createSubmissionSchema>;

export interface SubmissionLimits {
  readonly pendingForUser: number;
  readonly createdLast24h: number;
}

export type CreateSubmissionResult =
  | { readonly kind: "created"; readonly submission: SubmissionRecord }
  | { readonly kind: "user_not_found" }
  | { readonly kind: "user_banned" }
  | { readonly kind: "invalid_repo_url"; readonly error: string }
  | { readonly kind: "already_pending"; readonly existingSubmissionId: string | null }
  | { readonly kind: "already_listed"; readonly repoId: string }
  | {
      readonly kind: "limit_reached";
      readonly limit: "pending_limit" | "daily_limit";
      readonly limits: SubmissionLimits;
    };

function errorConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth += 1) {
    const record = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (record.code === "23505" && typeof record.constraint === "string") {
      return record.constraint;
    }
    current = record.cause;
  }
  return undefined;
}

/**
 * Create a queued pending submission after validating/normalizing the repo URL
 * and enforcing duplicate, pending-cap (3) and daily-cap (10) rules in one
 * transaction that locks the submitting user row.
 */
export async function createSubmission(
  db: Database,
  input: CreateSubmissionInput,
): Promise<CreateSubmissionResult> {
  const parsed = parseInput(createSubmissionSchema, input);
  const parsedUrl = parseSubmissionRepoUrl({ url: parsed.repoUrl });
  if (!parsedUrl.ok) {
    return { kind: "invalid_repo_url", error: parsedUrl.error };
  }
  const { owner, name, fullName, normalizedUrl } = parsedUrl.value;
  const windowStart = new Date(parsed.now.getTime() - 24 * 3600_000);
  const maxPending = 3;
  const maxDaily = 10;

  try {
    return await db.transaction(async (tx) => {
      const [user] = await tx
        .select({ id: users.id, bannedAt: users.bannedAt })
        .from(users)
        .where(eq(users.id, parsed.userId))
        .for("update");
      if (user === undefined) return { kind: "user_not_found" as const };
      if (user.bannedAt !== null) return { kind: "user_banned" as const };

      const [listedRepo] = await tx
        .select({ id: repos.id })
        .from(repos)
        .where(
          and(
            eq(repos.fullName, fullName),
            eq(repos.reviewState, "approved"),
            eq(repos.status, "listed"),
          ),
        )
        .limit(1);
      if (listedRepo !== undefined) {
        return { kind: "already_listed" as const, repoId: listedRepo.id };
      }

      const [pending] = await tx
        .select({ id: submissions.id })
        .from(submissions)
        .where(
          and(
            eq(submissions.status, "pending"),
            or(
              sql`lower(${submissions.repoUrl}) = ${normalizedUrl}`,
              and(eq(submissions.owner, owner), eq(submissions.name, name)),
            ),
          ),
        )
        .limit(1);
      if (pending !== undefined) {
        return { kind: "already_pending" as const, existingSubmissionId: pending.id };
      }

      const [counts] = await tx
        .select({
          pending: sql<number>`(count(*) filter (where ${submissions.status} = 'pending'))::int`,
          recent: sql<number>`(count(*) filter (where ${submissions.createdAt} >= ${windowStart}))::int`,
        })
        .from(submissions)
        .where(eq(submissions.submittedBy, parsed.userId));
      const limits: SubmissionLimits = {
        pendingForUser: counts?.pending ?? 0,
        createdLast24h: counts?.recent ?? 0,
      };
      if (limits.pendingForUser >= maxPending) {
        return { kind: "limit_reached" as const, limit: "pending_limit" as const, limits };
      }
      if (limits.createdLast24h >= maxDaily) {
        return { kind: "limit_reached" as const, limit: "daily_limit" as const, limits };
      }

      const [inserted] = await tx
        .insert(submissions)
        .values({
          submittedBy: parsed.userId,
          repoUrl: normalizedUrl,
          owner,
          name,
          pitch: parsed.pitch,
          submitterDeclaredMaintainer: parsed.submitterDeclaredMaintainer,
          status: "pending",
          checkState: "queued",
        })
        .returning();
      if (inserted === undefined) throw new Error("Submission insert returned no row");

      await insertSubmissionAudit(tx, {
        actorId: parsed.userId,
        action: "submission.created",
        target: inserted.id,
        meta: {
          repoUrl: normalizedUrl,
          fullName,
          pitchLength: parsed.pitch.length,
          submitterDeclaredMaintainer: parsed.submitterDeclaredMaintainer,
          checkState: "queued",
        },
      });

      return { kind: "created" as const, submission: toSubmissionRecord(inserted) };
    });
  } catch (error) {
    if (errorConstraint(error) === "submissions_pending_repo_url_key") {
      return { kind: "already_pending", existingSubmissionId: null };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Worker check claim + completion
// ---------------------------------------------------------------------------

const claimChecksSchema = z
  .object({
    now: validDateSchema,
    staleBefore: validDateSchema,
    limit: z.number().int().min(1).max(200).default(25),
  })
  .strict();
export type ClaimSubmissionChecksInput = z.input<typeof claimChecksSchema>;

/**
 * Claim queued checks (and stale `checking` rows that crashed mid-fetch) by
 * transitioning them to `checking` under `FOR UPDATE SKIP LOCKED`.
 */
export async function claimSubmissionChecks(
  db: Database,
  input: ClaimSubmissionChecksInput,
): Promise<SubmissionCheckItem[]> {
  const parsed = parseInput(claimChecksSchema, input);
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        submission: submissions,
        login: users.login,
        email: users.email,
      })
      .from(submissions)
      .innerJoin(users, eq(submissions.submittedBy, users.id))
      .where(
        and(
          eq(submissions.status, "pending"),
          or(
            eq(submissions.checkState, "queued"),
            and(
              eq(submissions.checkState, "checking"),
              lt(submissions.updatedAt, parsed.staleBefore),
            ),
          ),
        ),
      )
      .orderBy(asc(submissions.createdAt), asc(submissions.id))
      .limit(parsed.limit)
      .for("update", { of: submissions, skipLocked: true });
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.submission.id);
    await tx
      .update(submissions)
      .set({ checkState: "checking", checkError: null })
      .where(inArray(submissions.id, ids));
    return rows.map((row) => ({
      ...toSubmissionRecord(row.submission),
      checkState: "checking" as const,
      submitterLogin: row.login,
      submitterEmail: row.email,
    }));
  });
}

const completeCheckSchema = z
  .object({
    submissionId: uuidSchema,
    outcome: z.enum(["checked", "auto_rejected"]),
    facts: submissionRepoFactsSchema.nullable(),
    gates: z.array(
      z
        .object({
          gate: z.enum(SUBMISSION_GATES),
          passed: z.boolean(),
          message: z.string().min(1),
        })
        .strict(),
    ),
    rejectReason: z.string().trim().max(1000).nullable(),
    now: validDateSchema,
    email: z
      .object({
        recipient: z.string(),
        event: emailEventSchema,
        rendered: renderedEmailSchema,
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.outcome === "auto_rejected" &&
      (value.rejectReason === null || value.rejectReason.length === 0)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["rejectReason"],
        message: "required for auto_rejected",
      });
    }
  });
export type CompleteSubmissionCheckInput = z.input<typeof completeCheckSchema>;

export type CompleteSubmissionCheckResult =
  | {
      readonly kind: "completed";
      readonly submission: SubmissionRecord;
      readonly emailQueued: boolean;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "skipped"; readonly reason: "not_pending_or_not_checking" };

/**
 * Finish a worker check atomically: stores facts/gates, either leaves the row
 * pending (checked) for the curator or marks it auto_rejected with the exact
 * gate message, writes the audit entry and queues the matching notification
 * email idempotently.
 */
export async function completeSubmissionCheck(
  db: Database,
  input: CompleteSubmissionCheckInput,
): Promise<CompleteSubmissionCheckResult> {
  const parsed = parseInput(completeCheckSchema, input);
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(submissions)
      .where(eq(submissions.id, parsed.submissionId))
      .for("update");
    if (existing === undefined) return { kind: "not_found" as const };
    if (
      existing.status !== "pending" ||
      (existing.checkState !== "checking" && existing.checkState !== "queued")
    ) {
      return { kind: "skipped" as const, reason: "not_pending_or_not_checking" as const };
    }

    const autoRejected = parsed.outcome === "auto_rejected";
    const [updated] = await tx
      .update(submissions)
      .set({
        status: autoRejected ? "auto_rejected" : "pending",
        checkState: "checked",
        facts: parsed.facts === null ? {} : (parsed.facts as unknown as Record<string, unknown>),
        gates: parsed.gates,
        checkedAt: parsed.now,
        checkError: null,
        rejectReason: autoRejected ? parsed.rejectReason : null,
      })
      .where(eq(submissions.id, existing.id))
      .returning();
    if (updated === undefined) throw new Error("Submission check update returned no row");

    let emailQueued = false;
    if (parsed.email !== undefined && parsed.email !== null) {
      emailQueued = await insertEmailDelivery(tx, existing.id, {
        recipient: parsed.email.recipient,
        event: parsed.email.event,
        rendered: parsed.email.rendered,
      });
    }

    await insertSubmissionAudit(tx, {
      actorId: null,
      action: autoRejected ? "submission.auto_rejected" : "submission.checked",
      target: existing.id,
      meta: {
        outcome: parsed.outcome,
        gates: parsed.gates,
        rejectReason: autoRejected ? parsed.rejectReason : null,
        emailEvent: parsed.email?.event ?? null,
        emailQueued,
      },
    });

    return {
      kind: "completed" as const,
      submission: toSubmissionRecord(updated),
      emailQueued,
    };
  });
}

const failCheckSchema = z
  .object({
    submissionId: uuidSchema,
    error: z.string().trim().min(1).max(2000),
    now: validDateSchema,
  })
  .strict();
export type FailSubmissionCheckInput = z.input<typeof failCheckSchema>;

/** Record a fetch failure on a claimed check so it is visible and not retried forever. */
export async function failSubmissionCheck(
  db: Database,
  input: FailSubmissionCheckInput,
): Promise<{ readonly updated: boolean }> {
  const parsed = parseInput(failCheckSchema, input);
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(submissions)
      .where(eq(submissions.id, parsed.submissionId))
      .for("update");
    if (
      existing === undefined ||
      existing.status !== "pending" ||
      existing.checkState !== "checking"
    ) {
      return { updated: false };
    }
    await tx
      .update(submissions)
      .set({
        checkState: "failed",
        checkError: parsed.error,
        checkedAt: parsed.now,
      })
      .where(eq(submissions.id, existing.id));
    await insertSubmissionAudit(tx, {
      actorId: null,
      action: "submission.check_failed",
      target: existing.id,
      meta: { error: parsed.error },
    });
    return { updated: true };
  });
}

// ---------------------------------------------------------------------------
// Admin / reviewer decisions
// ---------------------------------------------------------------------------

type ReviewerActor =
  | { readonly kind: "ok"; readonly id: string; readonly login: string }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" };

async function loadReviewerActor(tx: DbTransaction, actorId: string): Promise<ReviewerActor> {
  const [actor] = await tx
    .select({ id: users.id, login: users.login, role: users.role, bannedAt: users.bannedAt })
    .from(users)
    .where(eq(users.id, actorId));
  if (actor === undefined) return { kind: "actor_not_found" };
  if (actor.bannedAt !== null || (actor.role !== "admin" && actor.role !== "reviewer")) {
    return { kind: "actor_forbidden" };
  }
  return { kind: "ok", id: actor.id, login: actor.login };
}

const approveSubmissionSchema = z
  .object({
    submissionId: uuidSchema,
    actorId: uuidSchema,
    now: validDateSchema,
    siteUrl: z.string().url(),
    curatedSummary: curatedSummarySchema,
    difficultyHint: difficultyHintSchema,
    difficultyHintIssueCount: difficultyHintCountSchema,
  })
  .strict();
export type ApproveSubmissionInput = z.input<typeof approveSubmissionSchema>;

export type ApproveSubmissionResult =
  | {
      readonly kind: "approved";
      readonly submission: SubmissionRecord;
      readonly repoId: string;
      readonly outboxQueued: true;
      readonly emailQueued: boolean;
    }
  | {
      readonly kind: "already";
      readonly submission: SubmissionRecord;
      readonly repoId: string | null;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" }
  | { readonly kind: "conflict"; readonly reason: string };

/**
 * Approve a checked pending submission: update the submission decision, create
 * or update the listed+approved repo row, upsert the durable ingestion outbox
 * (high-priority sync-repo), write audit rows and queue the submitter email.
 * Repeating an approval is an idempotent `already` no-op.
 */
export async function approveSubmission(
  db: Database,
  input: ApproveSubmissionInput,
): Promise<ApproveSubmissionResult> {
  const parsed = parseInput(approveSubmissionSchema, input);

  return db.transaction(async (tx) => {
    const actor = await loadReviewerActor(tx, parsed.actorId);
    if (actor.kind !== "ok") return { kind: actor.kind };

    const [submission] = await tx
      .select()
      .from(submissions)
      .where(eq(submissions.id, parsed.submissionId))
      .for("update");
    if (submission === undefined) return { kind: "not_found" as const };

    if (submission.status === "approved") {
      const [existingRepo] = await tx
        .select({ id: repos.id })
        .from(repos)
        .where(eq(repos.fullName, `${submission.owner}/${submission.name}`))
        .limit(1);
      return {
        kind: "already" as const,
        submission: toSubmissionRecord(submission),
        repoId: existingRepo?.id ?? null,
      };
    }
    if (submission.status === "rejected" || submission.status === "auto_rejected") {
      return { kind: "conflict" as const, reason: "This submission has already been rejected." };
    }
    if (submission.checkState !== "checked") {
      return {
        kind: "conflict" as const,
        reason:
          submission.checkState === "failed"
            ? "The automated repository check failed; this submission cannot be approved."
            : "The automated repository check is still running; wait for it to finish.",
      };
    }
    const facts = parseStoredFacts(submission.facts);
    if (facts === null) {
      return {
        kind: "conflict" as const,
        reason: "Stored repository facts are missing; re-run the check before approving.",
      };
    }

    const curatedSummary =
      parsed.curatedSummary === undefined || parsed.curatedSummary === null
        ? null
        : parsed.curatedSummary.trim().length > 0
          ? parsed.curatedSummary.trim()
          : null;
    const difficultyHint = parsed.difficultyHint ?? null;
    const difficultyHintIssueCount =
      difficultyHint === null
        ? null
        : (parsed.difficultyHintIssueCount ?? MIN_SUBMISSION_OPEN_ISSUES);
    const fullName = `${submission.owner}/${submission.name}`;
    const githubId = BigInt(facts.githubId);
    const now = parsed.now;

    const [existingRepo] = await tx
      .select()
      .from(repos)
      .where(eq(repos.githubId, githubId))
      .for("update");
    if (
      existingRepo !== undefined &&
      (existingRepo.status === "removed" || existingRepo.reviewState === "dismissed")
    ) {
      return {
        kind: "conflict" as const,
        reason: "The existing repository row is removed or dismissed and cannot be approved.",
      };
    }

    const discoveryEvidence: Record<string, unknown> = {
      ...(existingRepo?.discoveryEvidence ?? {}),
      submissionId: submission.id,
    };
    if (difficultyHint !== null) {
      discoveryEvidence.manualDifficulty = difficultyHint;
      discoveryEvidence.manualDifficultyIssueCount = difficultyHintIssueCount;
    }

    const repoFields = {
      nodeId: facts.nodeId,
      owner: submission.owner,
      name: submission.name,
      fullName,
      description: facts.description,
      primaryLanguage: facts.primaryLanguage,
      topics: [...facts.topics],
      licenseSpdx: facts.licenseSpdx,
      stars: facts.stars,
      forks: facts.forks,
      openIssuesCount: facts.openIssuesCount,
      pushedAt: facts.pushedAt === null ? null : new Date(facts.pushedAt),
      githubCreatedAt: new Date(facts.githubCreatedAt),
      defaultBranch: facts.defaultBranch,
      isArchived: facts.isArchived,
      isFork: facts.isFork,
      status: "listed" as const,
      reviewState: "approved" as const,
      approvedBy: existingRepo?.approvedBy ?? actor.id,
      approvedAt: existingRepo?.approvedAt ?? now,
      reviewedBy: actor.id,
      reviewedAt: now,
      reviewReason: null,
      reviewDeferredUntil: null,
      listedAt: existingRepo?.listedAt ?? now,
      discoveryEvidence,
      qualityGateStatus: "pass" as const,
      ...(curatedSummary !== null
        ? { summary: curatedSummary }
        : existingRepo?.summary !== undefined
          ? { summary: existingRepo.summary }
          : {}),
    };

    let repoRow: typeof repos.$inferSelect;
    if (existingRepo === undefined) {
      const [inserted] = await tx
        .insert(repos)
        .values({ githubId, ...repoFields })
        .returning();
      if (inserted === undefined) throw new Error("Repo insert returned no row");
      repoRow = inserted;
    } else {
      const [updated] = await tx
        .update(repos)
        .set(repoFields)
        .where(eq(repos.id, existingRepo.id))
        .returning();
      if (updated === undefined) throw new Error("Repo update returned no row");
      repoRow = updated;
    }

    await tx
      .insert(repoIngestionQueue)
      .values({
        repoId: repoRow.id,
        reason: "admin_approved",
        requestedBy: actor.id,
        requestedAt: now,
        processedAt: null,
      })
      .onConflictDoUpdate({
        target: repoIngestionQueue.repoId,
        set: {
          reason: "admin_approved",
          requestedBy: actor.id,
          requestedAt: now,
          processedAt: null,
        },
      });

    const [updatedSubmission] = await tx
      .update(submissions)
      .set({
        status: "approved",
        curatedSummary,
        difficultyHint,
        difficultyHintIssueCount,
        reviewedBy: actor.id,
        reviewedAt: now,
      })
      .where(eq(submissions.id, submission.id))
      .returning();
    if (updatedSubmission === undefined) {
      throw new Error("Submission approval update returned no row");
    }

    const [submitter] = await tx
      .select({ login: users.login, email: users.email })
      .from(users)
      .where(eq(users.id, submission.submittedBy));

    let emailQueued = false;
    if (submitter !== undefined && submitter.email !== null && submitter.email.trim().length > 0) {
      const rendered = renderSubmissionDecisionEmail({
        submissionId: submission.id,
        event: "approved",
        repoUrl: submission.repoUrl,
        repoFullName: fullName,
        submitterLogin: submitter.login,
        reason: null,
        curatedSummary,
        submissionsUrl: `${parsed.siteUrl.replace(/\/+$/, "")}/my/submissions`,
      });
      emailQueued = await insertEmailDelivery(tx, submission.id, {
        recipient: submitter.email,
        event: "approved",
        rendered,
      });
    }

    await insertSubmissionAudit(tx, {
      actorId: actor.id,
      action: "submission.approved",
      target: submission.id,
      meta: {
        repoId: repoRow.id,
        fullName,
        curatedSummary,
        difficultyHint,
        difficultyHintIssueCount,
        emailQueued,
        actorLogin: actor.login,
      },
    });
    await insertSubmissionAudit(tx, {
      actorId: actor.id,
      action: "repo.review_approved",
      target: repoRow.id,
      meta: {
        fullName,
        decision: "approved",
        source: "submission",
        submissionId: submission.id,
        curatedSummary,
        difficultyHint,
        difficultyHintIssueCount,
      },
    });

    return {
      kind: "approved" as const,
      submission: toSubmissionRecord(updatedSubmission),
      repoId: repoRow.id,
      outboxQueued: true as const,
      emailQueued,
    };
  });
}

const rejectSubmissionSchema = z
  .object({
    submissionId: uuidSchema,
    actorId: uuidSchema,
    reason: reasonSchema,
    now: validDateSchema,
    siteUrl: z.string().url(),
  })
  .strict();
export type RejectSubmissionInput = z.input<typeof rejectSubmissionSchema>;

export type RejectSubmissionResult =
  | {
      readonly kind: "rejected";
      readonly submission: SubmissionRecord;
      readonly emailQueued: boolean;
    }
  | { readonly kind: "already"; readonly submission: SubmissionRecord }
  | { readonly kind: "not_found" }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" }
  | { readonly kind: "conflict"; readonly reason: string };

/**
 * Reject a pending submission with a mandatory one-line-plus reason. Stores the
 * reason atomically, audits the decision and queues the submitter email.
 */
export async function rejectSubmission(
  db: Database,
  input: RejectSubmissionInput,
): Promise<RejectSubmissionResult> {
  const parsed = parseInput(rejectSubmissionSchema, input);
  return db.transaction(async (tx) => {
    const actor = await loadReviewerActor(tx, parsed.actorId);
    if (actor.kind !== "ok") return { kind: actor.kind };

    const [submission] = await tx
      .select()
      .from(submissions)
      .where(eq(submissions.id, parsed.submissionId))
      .for("update");
    if (submission === undefined) return { kind: "not_found" as const };
    if (submission.status === "rejected") {
      return { kind: "already" as const, submission: toSubmissionRecord(submission) };
    }
    if (submission.status !== "pending") {
      return {
        kind: "conflict" as const,
        reason:
          submission.status === "approved"
            ? "An approved submission cannot be rejected."
            : "This submission was already auto-rejected.",
      };
    }

    const [updated] = await tx
      .update(submissions)
      .set({
        status: "rejected",
        rejectReason: parsed.reason,
        reviewedBy: actor.id,
        reviewedAt: parsed.now,
      })
      .where(eq(submissions.id, submission.id))
      .returning();
    if (updated === undefined) throw new Error("Submission reject update returned no row");

    const fullName = `${submission.owner}/${submission.name}`;
    const [submitter] = await tx
      .select({ login: users.login, email: users.email })
      .from(users)
      .where(eq(users.id, submission.submittedBy));

    let emailQueued = false;
    if (submitter !== undefined && submitter.email !== null && submitter.email.trim().length > 0) {
      const rendered = renderSubmissionDecisionEmail({
        submissionId: submission.id,
        event: "rejected",
        repoUrl: submission.repoUrl,
        repoFullName: fullName,
        submitterLogin: submitter.login,
        reason: parsed.reason,
        curatedSummary: null,
        submissionsUrl: `${parsed.siteUrl.replace(/\/+$/, "")}/my/submissions`,
      });
      emailQueued = await insertEmailDelivery(tx, submission.id, {
        recipient: submitter.email,
        event: "rejected",
        rendered,
      });
    }

    await insertSubmissionAudit(tx, {
      actorId: actor.id,
      action: "submission.rejected",
      target: submission.id,
      meta: {
        fullName,
        reason: parsed.reason,
        emailQueued,
        actorLogin: actor.login,
      },
    });

    return {
      kind: "rejected" as const,
      submission: toSubmissionRecord(updated),
      emailQueued,
    };
  });
}

// ---------------------------------------------------------------------------
// Queue, dashboard and detail reads
// ---------------------------------------------------------------------------

export type SubmissionQueueFilter = "pending" | "approved" | "rejected";

const listSubmissionQueueSchema = z
  .object({
    status: z.enum(["pending", "approved", "rejected"]).default("pending"),
    cursor: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();
export type ListSubmissionQueueInput = z.input<typeof listSubmissionQueueSchema>;

const submissionQueueCursorSchema = z.object({
  c: z.string().min(1),
  i: uuidSchema,
});

/**
 * Keyset page of the curator queue filtered by pending/approved/rejected,
 * oldest first by (created_at ASC, id ASC) using
 * submissions_status_created_at_idx. `rejected` includes auto_rejected rows.
 */
export async function listSubmissionQueue(
  db: Database,
  input: ListSubmissionQueueInput = {},
): Promise<Page<SubmissionDetail>> {
  const parsed = parseInput(listSubmissionQueueSchema, input);
  const conditions = [
    parsed.status === "rejected"
      ? inArray(submissions.status, ["rejected", "auto_rejected"])
      : eq(submissions.status, parsed.status),
  ];
  if (parsed.cursor !== undefined) {
    const cursor = decodeCursor(parsed.cursor, submissionQueueCursorSchema);
    const createdAt = new Date(cursor.c);
    if (Number.isNaN(createdAt.getTime())) throw new QueryInputError("Invalid cursor date");
    const keyset = or(
      gt(submissions.createdAt, createdAt),
      and(eq(submissions.createdAt, createdAt), gt(submissions.id, cursor.i)),
    );
    if (keyset !== undefined) conditions.push(keyset);
  }
  const rows = await db
    .select({ submission: submissions, login: users.login })
    .from(submissions)
    .innerJoin(users, eq(submissions.submittedBy, users.id))
    .where(and(...conditions))
    .orderBy(asc(submissions.createdAt), asc(submissions.id))
    .limit(parsed.limit + 1);
  const hasMore = rows.length > parsed.limit;
  const pageRows = hasMore ? rows.slice(0, parsed.limit) : rows;
  const items: SubmissionDetail[] = pageRows.map((row) => ({
    ...toSubmissionRecord(row.submission),
    submitterLogin: row.login,
  }));
  const last = items[items.length - 1];
  return {
    items,
    nextCursor:
      hasMore && last !== undefined
        ? encodeCursor({ c: last.createdAt.toISOString(), i: last.id })
        : null,
  };
}

export interface SubmissionCounts {
  readonly pending: number;
  readonly approved: number;
  readonly rejected: number;
  readonly autoRejected: number;
  readonly total: number;
}

/** Queue tab counts in one aggregate over the status index. */
export async function getSubmissionCounts(db: Database): Promise<SubmissionCounts> {
  const [row] = await db
    .select({
      pending: sql<number>`(count(*) filter (where ${submissions.status} = 'pending'))::int`,
      approved: sql<number>`(count(*) filter (where ${submissions.status} = 'approved'))::int`,
      rejected: sql<number>`(count(*) filter (where ${submissions.status} = 'rejected'))::int`,
      autoRejected: sql<number>`(count(*) filter (where ${submissions.status} = 'auto_rejected'))::int`,
    })
    .from(submissions);
  const pending = row?.pending ?? 0;
  const approved = row?.approved ?? 0;
  const rejected = row?.rejected ?? 0;
  const autoRejected = row?.autoRejected ?? 0;
  return {
    pending,
    approved,
    rejected: rejected + autoRejected,
    autoRejected,
    total: pending + approved + rejected + autoRejected,
  };
}

const listUserSubmissionsSchema = z
  .object({
    userId: uuidSchema,
    cursor: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(100).default(20),
  })
  .strict();
export type ListUserSubmissionsInput = z.input<typeof listUserSubmissionsSchema>;

const userSubmissionsCursorSchema = z.object({
  c: z.string().min(1),
  i: uuidSchema,
});

/** Keyset page of one submitter's submissions, newest first. */
export async function listUserSubmissions(
  db: Database,
  input: ListUserSubmissionsInput,
): Promise<Page<SubmissionRecord>> {
  const parsed = parseInput(listUserSubmissionsSchema, input);
  const conditions = [eq(submissions.submittedBy, parsed.userId)];
  if (parsed.cursor !== undefined) {
    const cursor = decodeCursor(parsed.cursor, userSubmissionsCursorSchema);
    const createdAt = new Date(cursor.c);
    if (Number.isNaN(createdAt.getTime())) throw new QueryInputError("Invalid cursor date");
    const keyset = or(
      lt(submissions.createdAt, createdAt),
      and(eq(submissions.createdAt, createdAt), lt(submissions.id, cursor.i)),
    );
    if (keyset !== undefined) conditions.push(keyset);
  }
  const rows = await db
    .select()
    .from(submissions)
    .where(and(...conditions))
    .orderBy(desc(submissions.createdAt), desc(submissions.id))
    .limit(parsed.limit + 1);
  const hasMore = rows.length > parsed.limit;
  const pageRows = hasMore ? rows.slice(0, parsed.limit) : rows;
  const items = pageRows.map(toSubmissionRecord);
  const last = items[items.length - 1];
  return {
    items,
    nextCursor:
      hasMore && last !== undefined
        ? encodeCursor({ c: last.createdAt.toISOString(), i: last.id })
        : null,
  };
}

const getSubmissionSchema = z.object({ submissionId: uuidSchema }).strict();
export type GetSubmissionInput = z.input<typeof getSubmissionSchema>;

/** Full submission detail with submitter login for the review page. */
export async function getSubmissionForReview(
  db: Database,
  input: GetSubmissionInput,
): Promise<SubmissionDetail | null> {
  const parsed = parseInput(getSubmissionSchema, input);
  const [row] = await db
    .select({ submission: submissions, login: users.login })
    .from(submissions)
    .innerJoin(users, eq(users.id, submissions.submittedBy))
    .where(eq(submissions.id, parsed.submissionId))
    .limit(1);
  if (row === undefined) return null;
  return { ...toSubmissionRecord(row.submission), submitterLogin: row.login };
}

/**
 * Pure display helper for a pending submission whose worker check has not run
 * yet: builds a neutral gate result array so pages can render consistently.
 */
export function submissionGateSummary(
  submission: Pick<SubmissionRecord, "status" | "checkState" | "gates" | "rejectReason">,
): readonly SubmissionGateResult[] {
  if (submission.gates.length > 0) return submission.gates;
  if (submission.status === "pending" && submission.checkState !== "checked") {
    return [];
  }
  return submission.gates;
}
