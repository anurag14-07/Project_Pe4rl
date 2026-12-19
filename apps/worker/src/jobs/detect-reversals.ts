import type { ReversalCause } from "@osquest/core";
import { REVERSAL_RECHECK_MS } from "@osquest/core";
import { listReversalCandidates, reverseAwardForClaim } from "@osquest/db";
import type { JobContext } from "../context";
import { RateLimitedSignal } from "../github-port";
import type { DetectReversalsPayload } from "../payloads";

export const DEFAULT_REVERSAL_CANDIDATES_LIMIT = 100;

function parsePrNumberFromUrl(url: string): number | null {
  const match = /\/pull\/(\d+)(?:$|[/?#])/i.exec(url);
  if (match === null) return null;
  const value = Number.parseInt(match[1] ?? "", 10);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * Daily reversal scan: merged claims from the last 60 days are re-checked.
 * A reopened closing issue, a non-merged/closed PR, or a merged revert PR
 * referencing the award writes one negative `revert` ledger row (idempotent).
 */
export async function detectReversalsHandler(
  ctx: JobContext,
  payload: DetectReversalsPayload,
): Promise<void> {
  const limit = payload.limit ?? DEFAULT_REVERSAL_CANDIDATES_LIMIT;
  const now = ctx.now();
  const since = new Date(now.getTime() - REVERSAL_RECHECK_MS);
  let cursor: string | undefined;
  let candidates = 0;
  let reversed = 0;
  let alreadyReversed = 0;
  let unchanged = 0;
  let truncated = 0;
  let pages = 0;

  while (true) {
    if (ctx.signal.aborted) {
      ctx.stats.aborted = true;
      break;
    }
    const page = await listReversalCandidates(ctx.db, {
      since,
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (page.items.length === 0) break;
    pages += 1;

    for (const candidate of page.items) {
      if (ctx.signal.aborted) {
        ctx.stats.aborted = true;
        break;
      }
      candidates += 1;
      try {
        let cause: ReversalCause | null = null;

        const issue = await ctx.github.getIssueState(
          candidate.repoOwner,
          candidate.repoName,
          candidate.issueNumber,
        );
        if (issue.state === "open") {
          cause = "reopened";
        } else {
          const prNumber = candidate.prNumber ?? parsePrNumberFromUrl(candidate.prUrl);
          if (prNumber === null) {
            throw new Error(
              `Cannot determine PR number from claim resolved_pr_url ${candidate.prUrl}`,
            );
          }
          const pr = await ctx.github.getPullRequestState(
            candidate.repoOwner,
            candidate.repoName,
            prNumber,
          );
          if (!pr.merged || pr.state !== "closed") {
            cause = "force_closed";
          } else {
            const detection = await ctx.github.detectRevertPullRequest(
              candidate.repoOwner,
              candidate.repoName,
              prNumber,
            );
            if (detection.reverted) {
              cause = "reverted";
            } else if (detection.truncated) {
              truncated += 1;
            }
          }
        }

        if (cause === null) {
          unchanged += 1;
          continue;
        }
        const result = await reverseAwardForClaim(ctx.db, {
          claimId: candidate.claimId,
          cause,
          now,
        });
        switch (result.kind) {
          case "reversed":
            reversed += 1;
            break;
          case "already_reversed":
            alreadyReversed += 1;
            break;
          default:
            unchanged += 1;
            break;
        }
      } catch (error) {
        if (error instanceof RateLimitedSignal) {
          throw error;
        }
        ctx.stats.errors.push({
          kind: error instanceof Error ? error.name : "unknown",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (ctx.signal.aborted || page.nextCursor === null) break;
    cursor = page.nextCursor;
  }

  ctx.stats.itemsProcessed = candidates;
  ctx.stats.candidates = candidates;
  ctx.stats.pages = pages;
  ctx.stats.reversed = reversed;
  ctx.stats.alreadyReversed = alreadyReversed;
  ctx.stats.unchanged = unchanged;
  ctx.stats.truncated = truncated;
}
