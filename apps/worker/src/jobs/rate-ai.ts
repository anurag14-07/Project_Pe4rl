import { classifyIssue, pointsForRating } from "@osquest/core";
import { type AiRatingInput, aiRatingInputHash } from "../ai/input";
import { RATING_PROMPT_VERSION } from "../ai/prompt";
import { rateIssueWithAi } from "../ai/rater";
import type { JobContext } from "../context";
import { type RateAiPayload, REVALIDATE_WEB_MAX_TAGS } from "../payloads";
import {
  type AiRateCandidate,
  consumeAiDailyBudget,
  listAiRateCandidates,
  updateAiRatedIssue,
  updateFallbackRating,
} from "../store";

export const RATE_AI_BATCH_SIZE = 50;
export const BASE_RATE_AI_REVALIDATE_TAGS: readonly string[] = Object.freeze([
  "home",
  "issues",
  "repo-page",
]);
const DAY_MS = 24 * 3600_000;

export interface RateAiPreview {
  readonly issueId: string;
  readonly repoId: string;
  readonly title: string;
  readonly rating: number;
  readonly reason: string;
}

function toAiInput(candidate: AiRateCandidate): AiRatingInput {
  return {
    title: candidate.title,
    bodyExcerpt: candidate.bodyExcerpt,
    labels: candidate.labels,
    repoFullName: candidate.repoFullName,
    repoLanguage: candidate.repoLanguage,
    repoDescription: candidate.repoDescription,
  };
}

function isCurrentAiRating(
  candidate: AiRateCandidate,
  model: string,
  promptVersion: string,
  inputHash: string,
): boolean {
  return (
    candidate.ratingSource === "ai" &&
    candidate.ratingModel === model &&
    candidate.ratingPromptVersion === promptVersion &&
    candidate.ratingInputHash === inputHash
  );
}

/**
 * AI-rates issues of listed repos in keyset batches. Manual and calibrated
 * rows are never selected or updated. Each issue is idempotent: matching
 * model/prompt/hash rows are skipped before any budget or provider call.
 * Per-issue failures and budget exhaustion fall back to heuristic/label and
 * are retried on a later run.
 */
export async function rateAiHandler(ctx: JobContext, payload: RateAiPayload): Promise<void> {
  const ai = ctx.ai;
  if (ai === null) {
    ctx.stats.aiDisabled = true;
    ctx.stats.itemsProcessed = 0;
    ctx.stats.previews = [];
    return;
  }

  const dryRun = payload.dryRun === true;
  const repoId = payload.repoId ?? null;
  const limit = payload.limit ?? null;
  const model = ai.config.model;
  const promptVersion = RATING_PROMPT_VERSION;
  const day = ctx.now().toISOString().slice(0, 10);

  let afterId: string | null = null;
  let scanned = 0;
  let actionable = 0;
  let rated = 0;
  let updated = 0;
  let fallbacks = 0;
  let skippedCurrent = 0;
  let budgetExhausted = false;
  let stop = false;
  const affectedRepoIds = new Set<string>();
  const previews: RateAiPreview[] = [];

  while (!stop) {
    if (ctx.signal.aborted) {
      ctx.stats.aborted = true;
      ctx.stats.errors.push({ kind: "aborted", message: "Shutdown signal" });
      break;
    }
    const batch = await listAiRateCandidates(ctx.pool, afterId, repoId, RATE_AI_BATCH_SIZE);
    if (batch.length === 0) {
      break;
    }

    for (const candidate of batch) {
      if (limit !== null && actionable >= limit) {
        stop = true;
        break;
      }
      scanned += 1;

      try {
        const input = toAiInput(candidate);
        const inputHash = aiRatingInputHash(input);
        if (isCurrentAiRating(candidate, model, promptVersion, inputHash)) {
          skippedCurrent += 1;
          continue;
        }
        actionable += 1;

        const ageDays = Math.floor(
          Math.max(0, (ctx.now().getTime() - candidate.githubCreatedAt.getTime()) / DAY_MS),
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
        const fallbackSource = classified.source === "label" ? "label" : "heuristic";

        const result = await rateIssueWithAi(input, {
          client: ai.client,
          model,
          consumeBudget: () => consumeAiDailyBudget(ctx.pool, day, ai.config.dailyCallBudget),
          sleep: ai.sleep,
          signal: ctx.signal,
        });

        if (result.ok) {
          if (dryRun) {
            previews.push({
              issueId: candidate.id,
              repoId: candidate.repoId,
              title: candidate.title,
              rating: result.rating,
              reason: result.reason,
            });
            rated += 1;
          } else {
            const changed = await updateAiRatedIssue(ctx.pool, {
              id: candidate.id,
              rating: result.rating,
              reason: result.reason,
              ratingModel: model,
              ratingPromptVersion: promptVersion,
              ratingInputHash: inputHash,
              points: pointsForRating(result.rating),
            });
            rated += 1;
            if (changed) {
              updated += 1;
              affectedRepoIds.add(candidate.repoId);
            }
          }
          continue;
        }

        if (result.kind === "aborted") {
          ctx.stats.aborted = true;
          ctx.stats.errors.push({
            repoId: candidate.repoId,
            kind: "aborted",
            message: result.message,
          });
          stop = true;
          break;
        }

        ctx.stats.errors.push({
          repoId: candidate.repoId,
          kind: result.category,
          message: result.message,
        });

        if (!dryRun) {
          const fallbackChanged = await updateFallbackRating(ctx.pool, {
            id: candidate.id,
            rating: classified.rating,
            ratingSource: fallbackSource,
            ratingReasons: classified.reasons,
            points: pointsForRating(classified.rating),
          });
          fallbacks += 1;
          if (fallbackChanged) {
            updated += 1;
            affectedRepoIds.add(candidate.repoId);
          }
        }

        if (result.kind === "budget_exhausted" || result.budgetBlocked === true) {
          budgetExhausted = true;
          stop = true;
          break;
        }
      } catch (error) {
        ctx.stats.errors.push({
          repoId: candidate.repoId,
          kind: error instanceof Error ? error.name : "unknown",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (stop) {
      break;
    }
    const last = batch.at(-1);
    if (last === undefined || batch.length < RATE_AI_BATCH_SIZE) {
      break;
    }
    afterId = last.id;
  }

  let revalidateBatches = 0;
  if (!dryRun) {
    const tags = [
      ...BASE_RATE_AI_REVALIDATE_TAGS,
      ...[...affectedRepoIds].sort().map((id) => `repo:${id}`),
    ];
    for (let offset = 0; offset < tags.length; offset += REVALIDATE_WEB_MAX_TAGS) {
      const chunk = tags.slice(offset, offset + REVALIDATE_WEB_MAX_TAGS);
      if (chunk.length === 0) continue;
      await ctx.revalidate(chunk, "rate-ai");
      revalidateBatches += 1;
    }
  }

  ctx.stats.itemsProcessed = scanned;
  ctx.stats.rated = rated;
  ctx.stats.updated = updated;
  ctx.stats.fallbacks = fallbacks;
  ctx.stats.skippedCurrent = skippedCurrent;
  ctx.stats.budgetExhausted = budgetExhausted;
  ctx.stats.affectedRepos = affectedRepoIds.size;
  ctx.stats.revalidateBatches = revalidateBatches;
  ctx.stats.previews = previews;
}
