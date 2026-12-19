import {
  evaluateSubmissionGates,
  renderSubmissionCuratorEmail,
  renderSubmissionDecisionEmail,
  SUBMISSION_README_EXCERPT_MAX_LENGTH,
  type SubmissionRepoFacts,
  submissionReadmeExcerpt,
  submissionRepoFactsSchema,
} from "@osquest/core";
import {
  claimSubmissionChecks,
  completeSubmissionCheck,
  failSubmissionCheck,
  type SubmissionCheckItem,
} from "@osquest/db";
import type { RepoFacts } from "@osquest/github";
import type { JobContext } from "../context";
import { isNotFound, RateLimitedSignal } from "../github-port";
import type { CheckSubmissionsPayload } from "../payloads";
import { getRepoByFullName } from "../store";

/** Submissions checked per tick; oldest queued first so no row starves. */
export const DEFAULT_CHECK_SUBMISSIONS_LIMIT = 25;
/** A claimed check older than this is considered crashed and reclaimed. */
export const SUBMISSION_CHECK_STALE_MS = 10 * 60_000;

async function fetchRepoFacts(
  ctx: JobContext,
  owner: string,
  name: string,
): Promise<
  Pick<
    RepoFacts,
    | "githubId"
    | "nodeId"
    | "fullName"
    | "description"
    | "primaryLanguage"
    | "topics"
    | "licenseSpdx"
    | "stars"
    | "forks"
    | "openIssuesCount"
    | "pushedAt"
    | "createdAt"
    | "defaultBranch"
    | "isArchived"
    | "isFork"
  >
> {
  const result = await ctx.github.getRepo(owner, name);
  if (!result.notModified) {
    return result.repo;
  }
  // The ETag cache returned 304 for a repository that may already have a row
  // (for example a previously discovered pending repo). Reuse stored facts.
  const stored = await getRepoByFullName(ctx.pool, `${owner}/${name}`);
  if (stored === null) {
    throw new Error("GitHub returned Not Modified without cached repository facts");
  }
  return {
    githubId: stored.githubId,
    nodeId: stored.nodeId,
    fullName: stored.fullName,
    description: stored.description,
    primaryLanguage: stored.primaryLanguage,
    topics: stored.topics,
    licenseSpdx: stored.licenseSpdx,
    stars: stored.stars,
    forks: stored.forks,
    openIssuesCount: stored.openIssuesCount,
    pushedAt: stored.pushedAt,
    createdAt: stored.githubCreatedAt ?? new Date(0),
    defaultBranch: stored.defaultBranch,
    isArchived: stored.isArchived,
    isFork: stored.isFork,
  };
}

async function fetchReadmeExcerpt(
  ctx: JobContext,
  owner: string,
  name: string,
): Promise<{ readonly readmePresent: boolean; readonly readmeExcerpt: string | null }> {
  try {
    const result = await ctx.github.getReadme(owner, name, {
      maxChars: SUBMISSION_README_EXCERPT_MAX_LENGTH,
    });
    if (result.notModified) {
      throw new Error("GitHub returned Not Modified for README without content");
    }
    const excerpt = submissionReadmeExcerpt(result.file.content);
    return { readmePresent: excerpt !== null, readmeExcerpt: excerpt };
  } catch (error) {
    if (isNotFound(error)) {
      return { readmePresent: false, readmeExcerpt: null };
    }
    throw error;
  }
}

async function processSubmission(
  ctx: JobContext,
  item: SubmissionCheckItem,
  now: Date,
): Promise<{
  readonly outcome: "checked" | "auto_rejected" | "skipped";
  readonly emailQueued: boolean;
}> {
  const repo = await fetchRepoFacts(ctx, item.owner, item.name);
  const readme = await fetchReadmeExcerpt(ctx, item.owner, item.name);
  const facts: SubmissionRepoFacts = submissionRepoFactsSchema.parse({
    githubId: repo.githubId.toString(),
    nodeId: repo.nodeId,
    fullName: repo.fullName,
    description: repo.description,
    primaryLanguage: repo.primaryLanguage,
    topics: [...repo.topics],
    licenseSpdx: repo.licenseSpdx,
    stars: repo.stars,
    forks: repo.forks,
    openIssuesCount: repo.openIssuesCount,
    pushedAt: repo.pushedAt === null ? null : repo.pushedAt.toISOString(),
    githubCreatedAt: repo.createdAt.toISOString(),
    defaultBranch: repo.defaultBranch,
    isArchived: repo.isArchived,
    isFork: repo.isFork,
    readmePresent: readme.readmePresent,
    readmeExcerpt: readme.readmeExcerpt,
    fetchedAt: now.toISOString(),
  });
  const evaluation = evaluateSubmissionGates({ facts, nowMs: now.getTime() });
  const outcome = evaluation.passed ? "checked" : "auto_rejected";
  const submissionsUrl = `${ctx.siteUrl.replace(/\/+$/, "")}/my/submissions`;

  let email: {
    readonly recipient: string;
    readonly event: "curator_pending" | "auto_rejected";
    readonly rendered: { readonly subject: string; readonly html: string; readonly text: string };
  } | null = null;

  if (outcome === "auto_rejected") {
    if (item.submitterEmail !== null && item.submitterEmail.trim().length > 0) {
      email = {
        recipient: item.submitterEmail,
        event: "auto_rejected",
        rendered: renderSubmissionDecisionEmail({
          submissionId: item.id,
          event: "auto_rejected",
          repoUrl: item.repoUrl,
          repoFullName: facts.fullName,
          submitterLogin: item.submitterLogin,
          reason: evaluation.rejectReason,
          curatedSummary: null,
          submissionsUrl,
        }),
      };
    }
  } else if (ctx.email.curatorEmail !== null) {
    email = {
      recipient: ctx.email.curatorEmail,
      event: "curator_pending",
      rendered: renderSubmissionCuratorEmail({
        submissionId: item.id,
        repoUrl: item.repoUrl,
        facts,
        pitch: item.pitch,
        submitterLogin: item.submitterLogin,
        submitterIsOwner: item.submitterIsOwner,
        submitterDeclaredMaintainer: item.submitterDeclaredMaintainer,
        reviewUrl: `${ctx.siteUrl.replace(/\/+$/, "")}/admin/submissions/${item.id}`,
      }),
    };
  }

  const completed = await completeSubmissionCheck(ctx.db, {
    submissionId: item.id,
    outcome,
    facts,
    gates: [...evaluation.results],
    rejectReason: evaluation.rejectReason,
    now,
    email,
  });
  if (completed.kind !== "completed") {
    return { outcome: "skipped", emailQueued: false };
  }
  return { outcome, emailQueued: completed.emailQueued };
}

function errorMessage(error: unknown): string {
  if (isNotFound(error)) return "Repository not found on GitHub (or it is private).";
  return error instanceof Error ? error.message : String(error);
}

/**
 * Claim up to `limit` queued (or stale `checking`) submissions and fetch each
 * repository's facts and README exactly once. Gates are evaluated by
 * `@osquest/core`; failures auto-reject with a specific reason and queue the
 * submitter email, while passing submissions queue the curator email.
 * Per-item errors are recorded on the submission and never fail the batch.
 */
export async function checkSubmissionsHandler(
  ctx: JobContext,
  payload: CheckSubmissionsPayload,
): Promise<void> {
  const limit = payload.limit ?? DEFAULT_CHECK_SUBMISSIONS_LIMIT;
  const claimedAt = ctx.now();
  const items = await claimSubmissionChecks(ctx.db, {
    now: claimedAt,
    staleBefore: new Date(claimedAt.getTime() - SUBMISSION_CHECK_STALE_MS),
    limit,
  });
  let checked = 0;
  let autoRejected = 0;
  let emailsQueued = 0;
  let failedCount = 0;
  try {
    for (const item of items) {
      if (ctx.signal.aborted) break;
      try {
        const result = await processSubmission(ctx, item, ctx.now());
        if (result.emailQueued) emailsQueued += 1;
        if (result.outcome === "checked") checked += 1;
        if (result.outcome === "auto_rejected") autoRejected += 1;
      } catch (error) {
        if (error instanceof RateLimitedSignal) throw error;
        if (error instanceof Error && error.name === "AbortError") break;
        const message = errorMessage(error).slice(0, 1000);
        const failed = await failSubmissionCheck(ctx.db, {
          submissionId: item.id,
          error: message,
          now: ctx.now(),
        });
        if (failed.updated) {
          failedCount += 1;
          ctx.stats.errors.push({
            kind: isNotFound(error) ? "not_found" : error instanceof Error ? error.name : "unknown",
            message,
          });
        }
        ctx.logger.warn({ submissionId: item.id, err: message }, "submission check failed");
      }
    }
  } finally {
    ctx.stats.claimed = items.length;
    ctx.stats.checked = checked;
    ctx.stats.autoRejected = autoRejected;
    ctx.stats.emailsQueued = emailsQueued;
    ctx.stats.failed = failedCount;
  }
}
