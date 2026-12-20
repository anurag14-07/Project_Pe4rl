import {
  detectReciprocalPairs,
  isBurstFarming,
  RECIPROCAL_LOOKBACK_MS,
  type ReciprocalPrInput,
  selectQualifyingMergedPr,
} from "@osquest/core";
import {
  type AbuseMergeEvent,
  awardMergedClaim,
  CLAIM_REJECTED_MERGED_BY_UNKNOWN,
  listActiveClaimsForUser,
  listMergeEventsForAbuse,
  listVerificationUsers,
  markUserClaimsChecked,
  recordAbuseFlag,
  rejectClaim,
  type VerifiableClaim,
} from "@osquest/db";
import type { MergedPrFacts } from "@osquest/github";
import type { JobContext } from "../context";
import { RateLimitedSignal } from "../github-port";
import type { VerifyClaimsPayload } from "../payloads";

/** Users processed per verify-claims tick. Oldest-checked-first selection rotates. */
export const DEFAULT_VERIFY_USERS_LIMIT = 100;
/** Upper bound on userMergedPullRequests pages fetched per user per tick. */
export const VERIFY_CLAIMS_MAX_PR_PAGES = 5;

function normalizeLogin(login: string): string {
  return login.trim().toLowerCase();
}

function toQualificationPr(pr: MergedPrFacts) {
  return {
    nodeId: pr.nodeId,
    number: pr.number,
    url: pr.url,
    authorLogin: pr.authorLogin,
    mergedAtMs: pr.mergedAt.getTime(),
    repoFullName: pr.repository.fullName,
    closingIssues: pr.closingIssues.map((reference) => ({
      number: reference.number,
      repoFullName: reference.repoFullName,
    })),
  };
}

function reciprocalInputsFromEvents(events: readonly AbuseMergeEvent[]): ReciprocalPrInput[] {
  const inputs: ReciprocalPrInput[] = [];
  for (const event of events) {
    const author = event.prAuthor?.trim() ?? "";
    const mergedBy = event.mergedBy?.trim() ?? "";
    if (author.length === 0 || mergedBy.length === 0) continue;
    inputs.push({ author, mergedBy });
  }
  return inputs;
}

/**
 * After at least one award, run the pure anti-abuse checks over the lookback
 * window. A hit flags the user for admin review via audit_log and users columns;
 * it never bans automatically.
 */
async function flagAbuseIfNeeded(
  ctx: JobContext,
  user: { readonly userId: string; readonly login: string },
  now: Date,
): Promise<number> {
  const since = new Date(now.getTime() - RECIPROCAL_LOOKBACK_MS);
  const events = await listMergeEventsForAbuse(ctx.db, {
    userId: user.userId,
    login: user.login,
    since,
  });
  let flagged = 0;
  const login = normalizeLogin(user.login);

  const pairs = detectReciprocalPairs(reciprocalInputsFromEvents(events)).filter((pair) =>
    pair.users.some((pairLogin) => normalizeLogin(pairLogin) === login),
  );
  if (pairs.length > 0) {
    await recordAbuseFlag(ctx.db, {
      userId: user.userId,
      reason: "reciprocal_merges",
      details: {
        login: user.login,
        pairs: pairs.map((pair) => ({
          users: pair.users,
          counts: pair.counts,
          reasons: pair.reasons,
        })),
      },
      now,
    });
    flagged += 1;
  }

  const ownEvents = events
    .filter((event) => event.userId === user.userId)
    .map((event) => ({ userId: user.userId, mergedAt: event.createdAt.getTime() }));
  const burstFlags = isBurstFarming(ownEvents, now.getTime()).filter(
    (flag) => flag.userId === user.userId,
  );
  if (burstFlags.length > 0) {
    await recordAbuseFlag(ctx.db, {
      userId: user.userId,
      reason: "burst_farming",
      details: {
        login: user.login,
        flags: burstFlags.map((flag) => ({
          mergeCount: flag.mergeCount,
          windowStart: flag.windowStart,
          windowEnd: flag.windowEnd,
          reasons: flag.reasons,
        })),
      },
      now,
    });
    flagged += 1;
  }

  return flagged;
}

async function processClaim(
  ctx: JobContext,
  user: { readonly userId: string; readonly login: string },
  claim: VerifiableClaim,
  prs: readonly MergedPrFacts[],
  qualificationPrs: readonly ReturnType<typeof toQualificationPr>[],
  now: Date,
  counters: {
    awarded: number;
    rejected: number;
    alreadyAwarded: number;
  },
): Promise<void> {
  const selection = selectQualifyingMergedPr({
    claim: {
      claimId: claim.claimId,
      issueNumber: claim.issueNumber,
      repoFullName: claim.repoFullName,
      claimantLogin: user.login,
      claimedAtMs: claim.claimedAt.getTime(),
    },
    pullRequests: [...qualificationPrs],
  });
  if (selection.selected === null) return;

  const selected = selection.selected;
  const pr = prs.find((candidate) => candidate.nodeId === selected.nodeId);
  if (pr === undefined) return;
  const matchReasons =
    selection.matches.find((entry) => entry.pr.nodeId === selected.nodeId)?.result.reasons ?? [];

  if (pr.mergedByLogin === null || pr.mergedByLogin.trim().length === 0) {
    const rejectedResult = await rejectClaim(ctx.db, {
      claimId: claim.claimId,
      userId: user.userId,
      reasonCode: CLAIM_REJECTED_MERGED_BY_UNKNOWN,
      prNodeId: pr.nodeId,
      prNumber: pr.number,
      prUrl: pr.url,
      reasons: [
        ...matchReasons,
        "Merged PR has no mergedBy login, so its merger cannot be verified.",
      ],
      now,
    });
    if (rejectedResult.kind === "rejected") {
      counters.rejected += 1;
    }
    return;
  }

  const awardResult = await awardMergedClaim(ctx.db, {
    claimId: claim.claimId,
    userId: user.userId,
    prNodeId: pr.nodeId,
    prNumber: pr.number,
    prUrl: pr.url,
    prAuthor: pr.authorLogin ?? user.login,
    mergedBy: pr.mergedByLogin,
    mergedAt: pr.mergedAt,
    additions: pr.additions,
    deletions: pr.deletions,
    // "unknown" is treated as false so no test bonus is granted.
    touchesTests: pr.testsTouched === "yes",
    now,
    siteUrl: ctx.siteUrl,
  });
  switch (awardResult.kind) {
    case "awarded":
      counters.awarded += 1;
      break;
    case "rejected":
      counters.rejected += 1;
      break;
    case "already_awarded":
      counters.alreadyAwarded += 1;
      break;
    default:
      break;
  }
}

/**
 * Matches merged PRs authored by claimants to their active claims. Per-user
 * failures are recorded and never abort the batch; rate limits bubble up so
 * the runner can defer the job.
 *
 * `fastLane` narrows selection to users with an active claim created in the
 * last 24 hours (the every-2-minute schedule); the every-10-minute schedule
 * processes all users with active claims, oldest `claims_checked_at` first.
 */
export async function verifyClaimsHandler(
  ctx: JobContext,
  payload: VerifyClaimsPayload,
): Promise<void> {
  const fastLane = payload.fastLane ?? false;
  const limit = payload.limit ?? DEFAULT_VERIFY_USERS_LIMIT;
  const now = ctx.now();
  const users = await listVerificationUsers(ctx.db, { now, fastLane, limit });
  let usersChecked = 0;
  let claimsChecked = 0;
  const counters = { awarded: 0, rejected: 0, alreadyAwarded: 0 };
  let abuseFlagged = 0;

  for (const user of users) {
    if (ctx.signal.aborted) {
      ctx.stats.aborted = true;
      break;
    }
    try {
      const claims = await listActiveClaimsForUser(ctx.db, { userId: user.userId });
      let awardedForUser = 0;
      if (claims.length > 0) {
        const earliestClaimedAt = claims.reduce(
          (earliest, claim) =>
            claim.claimedAt.getTime() < earliest.getTime() ? claim.claimedAt : earliest,
          claims[0]?.claimedAt ?? now,
        );
        const merged = await ctx.github.userMergedPullRequests(user.login, {
          mergedSince: earliestClaimedAt,
          maxPages: VERIFY_CLAIMS_MAX_PR_PAGES,
        });
        const prs = merged.pullRequests;
        const qualificationPrs = prs.map(toQualificationPr);
        for (const claim of claims) {
          claimsChecked += 1;
          const before = counters.awarded;
          await processClaim(ctx, user, claim, prs, qualificationPrs, now, counters);
          if (counters.awarded > before) {
            awardedForUser += 1;
          }
        }
      }
      if (awardedForUser > 0) {
        abuseFlagged += await flagAbuseIfNeeded(ctx, user, now);
        try {
          await ctx.enqueue(
            "evaluate-decorations",
            { userId: user.userId },
            { singletonKey: `evaluate-decorations:${user.userId}` },
          );
        } catch (error) {
          ctx.stats.errors.push({
            kind: "enqueue",
            message: `evaluate-decorations ${user.userId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          });
        }
      }
      usersChecked += 1;
    } catch (error) {
      if (error instanceof RateLimitedSignal) {
        throw error;
      }
      ctx.stats.errors.push({
        kind: error instanceof Error ? error.name : "unknown",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      await markUserClaimsChecked(ctx.db, { userId: user.userId, now }).catch(() => undefined);
    }
  }

  ctx.stats.itemsProcessed = usersChecked;
  ctx.stats.usersChecked = usersChecked;
  ctx.stats.claimsChecked = claimsChecked;
  ctx.stats.awarded = counters.awarded;
  ctx.stats.rejected = counters.rejected;
  ctx.stats.alreadyAwarded = counters.alreadyAwarded;
  ctx.stats.abuseFlagged = abuseFlagged;
  ctx.stats.fastLane = fastLane;
}
