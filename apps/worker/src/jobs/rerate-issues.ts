import { classifyIssue, pointsForRating } from "@osquest/core";
import type { JobContext } from "../context";
import { REVALIDATE_WEB_MAX_TAGS, type RerateIssuesPayload } from "../payloads";
import { listRerateBatch, updateReratedIssue } from "../store";

export const DEFAULT_RERATE_BATCH_SIZE = 500;
export const BASE_RERATE_REVALIDATE_TAGS: readonly string[] = Object.freeze([
  "home",
  "issues",
  "repo-page",
]);
const DAY_MS = 24 * 3600_000;

/**
 * Recomputes heuristic/label ratings in keyset batches, skipping ai/calibrated/
 * manual rating sources. Claim rows are frozen at claim time and are never
 * modified. Safe to rerun: unchanged rows are no-ops.
 */
export async function rerateIssuesHandler(
  ctx: JobContext,
  payload: RerateIssuesPayload,
): Promise<void> {
  const batchSize = payload.batchSize ?? DEFAULT_RERATE_BATCH_SIZE;
  const now = ctx.now();
  let afterId: string | null = null;
  let scanned = 0;
  let updated = 0;
  let batches = 0;
  const affectedRepoIds = new Set<string>();

  while (true) {
    if (ctx.signal.aborted) {
      ctx.stats.aborted = true;
      ctx.stats.errors.push({ kind: "aborted", message: "Shutdown signal" });
      break;
    }
    const batch = await listRerateBatch(ctx.pool, afterId, batchSize);
    if (batch.length === 0) break;
    batches += 1;

    for (const candidate of batch) {
      scanned += 1;
      try {
        // Whole days keep rating reasons stable across reruns; the >= 180 day
        // threshold is unaffected because ages are non-negative.
        const ageDays = Math.floor(
          Math.max(0, (now.getTime() - candidate.githubCreatedAt.getTime()) / DAY_MS),
        );
        const classified = classifyIssue({
          title: candidate.title,
          body: candidate.bodyExcerpt,
          labels: [...candidate.labels],
          commentsCount: candidate.commentsCount,
          ageDays,
          bodyLength: candidate.bodyExcerpt?.length ?? 0,
          repoLanguage: candidate.repoLanguage,
          mentionedFilesCount: candidate.mentionedFilesCount,
        });
        // classifyIssue only returns "manual" when a manual override is passed,
        // which the rerate path never supplies.
        if (classified.source === "manual") continue;
        const changed = await updateReratedIssue(ctx.pool, {
          id: candidate.id,
          rating: classified.rating,
          ratingSource: classified.source === "label" ? "label" : "heuristic",
          ratingReasons: classified.reasons,
          points: pointsForRating(classified.rating),
        });
        if (changed) {
          updated += 1;
          affectedRepoIds.add(candidate.repoId);
        }
      } catch (error) {
        ctx.stats.errors.push({
          repoId: candidate.repoId,
          kind: error instanceof Error ? error.name : "unknown",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const last = batch.at(-1);
    if (last === undefined || batch.length < batchSize) break;
    afterId = last.id;
  }

  const tags = [
    ...BASE_RERATE_REVALIDATE_TAGS,
    ...[...affectedRepoIds].sort().map((repoId) => `repo:${repoId}`),
  ];
  let revalidateBatches = 0;
  for (let offset = 0; offset < tags.length; offset += REVALIDATE_WEB_MAX_TAGS) {
    const chunk = tags.slice(offset, offset + REVALIDATE_WEB_MAX_TAGS);
    if (chunk.length === 0) continue;
    await ctx.revalidate(chunk, "rerate-issues");
    revalidateBatches += 1;
  }

  ctx.stats.batches = batches;
  ctx.stats.itemsProcessed = scanned;
  ctx.stats.updated = updated;
  ctx.stats.affectedRepos = affectedRepoIds.size;
  ctx.stats.revalidateBatches = revalidateBatches;
}
