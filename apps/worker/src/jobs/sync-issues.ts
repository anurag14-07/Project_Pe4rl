import {
  classifyIssue,
  MIN_SUBMISSION_OPEN_ISSUES,
  manualDifficultySchema,
  pointsForRating,
} from "@osquest/core";
import type { IssueFacts, IssuesPageResult } from "@osquest/github";
import { z } from "zod";
import type { JobContext } from "../context";
import type { SyncIssuesPayload } from "../payloads";
import { getRepoById, type IssueUpsertRow, upsertIssuesAndClose } from "../store";

export const DEFAULT_SYNC_ISSUES_MAX_PAGES = 25;
export const DEFAULT_SYNC_ISSUES_PAGE_SIZE = 50;

const manualDifficultyHintSchema = z.object({
  manualDifficulty: manualDifficultySchema,
  manualDifficultyIssueCount: z.number().int().min(1).max(500).nullable().optional(),
});

/** Read the optional curator manual-difficulty hint stored on repos.discovery_evidence. */
export function readManualDifficultyHint(
  discoveryEvidence: Record<string, unknown>,
): { readonly difficulty: "easy" | "medium" | "hard"; readonly issueCount: number } | null {
  const parsed = manualDifficultyHintSchema.safeParse(discoveryEvidence);
  if (!parsed.success) return null;
  return {
    difficulty: parsed.data.manualDifficulty,
    issueCount: parsed.data.manualDifficultyIssueCount ?? MIN_SUBMISSION_OPEN_ISSUES,
  };
}

function toUpsertRow(
  ctx: JobContext,
  repoLanguage: string | null,
  issue: IssueFacts,
): IssueUpsertRow {
  const now = ctx.now();
  const ageDays = Math.floor(
    Math.max(0, (now.getTime() - issue.githubCreatedAt.getTime()) / (24 * 3600_000)),
  );
  const classified = classifyIssue({
    title: issue.title,
    body: issue.bodyExcerpt,
    labels: [...issue.labels],
    commentsCount: issue.commentsCount,
    ageDays,
    bodyLength: issue.bodyExcerpt?.length ?? 0,
    repoLanguage,
    mentionedFilesCount: issue.mentionedFilesCount,
  });
  return {
    githubId: issue.githubId,
    nodeId: issue.nodeId,
    number: issue.number,
    title: issue.title,
    bodyExcerpt: issue.bodyExcerpt,
    mentionedFilesCount: issue.mentionedFilesCount,
    labels: issue.labels,
    commentsCount: issue.commentsCount,
    authorLogin: issue.authorLogin,
    githubCreatedAt: issue.githubCreatedAt,
    githubUpdatedAt: issue.githubUpdatedAt,
    rating: classified.rating,
    ratingSource: classified.source,
    ratingReasons: classified.reasons,
    points: pointsForRating(classified.rating),
  };
}

/**
 * Fetches every open issue page first. Issues are only upserted/closed after a
 * COMPLETE successful fetch; a page-cap hit or a failed page records
 * `truncated: true` and leaves stored issues untouched.
 */
export async function syncIssuesHandler(
  ctx: JobContext,
  payload: SyncIssuesPayload,
): Promise<void> {
  const row = await getRepoById(ctx.pool, payload.repoId);
  if (row === null) {
    throw new Error(`Repo row not found: ${payload.repoId}`);
  }
  if (row.status === "removed") {
    ctx.stats.skippedRemoved = true;
    return;
  }
  if (row.reviewState !== "approved" || row.status !== "listed") {
    ctx.stats.skippedNotEligible = true;
    return;
  }

  const maxPages = payload.maxPages ?? DEFAULT_SYNC_ISSUES_MAX_PAGES;
  const pageSize = payload.pageSize ?? DEFAULT_SYNC_ISSUES_PAGE_SIZE;
  const collected: IssueFacts[] = [];
  let cursor: string | null = null;
  let complete = false;
  let pagesFetched = 0;

  for (let page = 0; page < maxPages; page += 1) {
    if (ctx.signal.aborted) {
      ctx.stats.truncated = true;
      ctx.stats.errors.push({ repoId: row.id, kind: "aborted", message: "Shutdown signal" });
      return;
    }
    let result: IssuesPageResult;
    try {
      result = await ctx.github.issuesPage(row.owner, row.name, cursor, { pageSize });
    } catch (error) {
      ctx.stats.truncated = true;
      ctx.stats.pagesFetched = pagesFetched;
      ctx.stats.errors.push({
        repoId: row.id,
        kind: error instanceof Error ? error.name : "unknown",
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    pagesFetched += 1;
    collected.push(...result.issues);
    if (!result.hasNextPage) {
      complete = true;
      break;
    }
    if (result.nextCursor === null) {
      break;
    }
    cursor = result.nextCursor;
  }

  ctx.stats.pagesFetched = pagesFetched;
  if (!complete) {
    ctx.stats.truncated = true;
    ctx.stats.itemsProcessed = 0;
    return;
  }

  const rows = collected.map((issue) => toUpsertRow(ctx, row.primaryLanguage, issue));
  const manualDifficulty = readManualDifficultyHint(row.discoveryEvidence);
  const { closed } = await upsertIssuesAndClose(ctx.pool, row.id, rows, ctx.now(), true, {
    aiEnabled: ctx.ai !== null,
    manualDifficulty,
  });
  ctx.stats.itemsProcessed = rows.length;
  ctx.stats.closed = closed;
  ctx.stats.truncated = false;

  if (row.reviewState === "approved" && row.status === "listed") {
    await ctx.enqueue("rate-ai", { repoId: row.id }, { singletonKey: `rate-ai:${row.id}` });
  }
}
