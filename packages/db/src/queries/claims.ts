import { claimRatingGate, MAX_ACTIVE_CLAIMS_PER_USER, pointsForRating } from "@osquest/core";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { claims, issues, repos, users } from "../schema";
import { parseInput, UUID_REGEX } from "./cursor";

/**
 * Claim persistence helpers for Part 7A: start (insert or reactivate) and
 * abandon. Verification, awarding and reversals belong to the worker (7B).
 *
 * Every transition runs in one transaction that locks the user row first, so
 * concurrent starts/abandons for the same user serialize and the active-claim
 * limit cannot be raced. Issues and repositories are share-locked to read a
 * consistent rating/state while a worker sync may update them.
 */

const claimTargetSchema = z
  .object({
    userId: z.string().regex(UUID_REGEX),
    issueId: z.string().regex(UUID_REGEX),
  })
  .strict();
export type ClaimTargetInput = z.input<typeof claimTargetSchema>;

const startClaimSchema = z
  .object({
    userId: z.string().regex(UUID_REGEX),
    issueId: z.string().regex(UUID_REGEX),
    aiRatingEnabled: z.boolean(),
    now: z.date().refine((value) => !Number.isNaN(value.getTime()), "now must be a valid Date"),
  })
  .strict();
export type StartClaimInput = z.input<typeof startClaimSchema>;

const listActiveClaimsSchema = z.object({ userId: z.string().regex(UUID_REGEX) }).strict();
export type ListActiveClaimIssueIdsInput = z.input<typeof listActiveClaimsSchema>;

export type ClaimStatus = "active" | "merged" | "abandoned" | "expired" | "rejected";
export type ClaimDifficulty = "easy" | "medium" | "hard";

export interface ClaimRecord {
  readonly id: string;
  readonly userId: string;
  readonly issueId: string;
  readonly status: ClaimStatus;
  readonly ratingAtClaim: number;
  readonly pointsAtClaim: number;
  readonly difficultyAtClaim: ClaimDifficulty | null;
  readonly claimedAt: Date;
}

export type StartClaimResult =
  | { readonly kind: "created"; readonly claim: ClaimRecord; readonly url: string }
  | { readonly kind: "existing"; readonly claim: ClaimRecord; readonly url: string }
  | { readonly kind: "reactivated"; readonly claim: ClaimRecord; readonly url: string }
  | { readonly kind: "user_not_found" }
  | { readonly kind: "banned" }
  | { readonly kind: "issue_not_found" }
  | { readonly kind: "closed" }
  | { readonly kind: "repo_unlisted"; readonly repoStatus: string }
  | { readonly kind: "rating_in_progress"; readonly reasons: readonly string[] }
  | { readonly kind: "manual_review"; readonly reasons: readonly string[] }
  | { readonly kind: "limit_reached"; readonly limit: number }
  | { readonly kind: "duplicate_inactive"; readonly status: ClaimStatus };

export type AbandonClaimResult =
  | { readonly kind: "abandoned" | "already_abandoned"; readonly claim: ClaimRecord }
  | { readonly kind: "user_not_found" }
  | { readonly kind: "banned" }
  | { readonly kind: "not_found" }
  | { readonly kind: "conflict"; readonly status: ClaimStatus };

type ClaimRow = typeof claims.$inferSelect;

function toClaimRecord(row: ClaimRow): ClaimRecord {
  return {
    id: row.id,
    userId: row.userId,
    issueId: row.issueId,
    status: row.status,
    ratingAtClaim: row.ratingAtClaim,
    pointsAtClaim: row.pointsAtClaim,
    difficultyAtClaim: row.difficultyAtClaim,
    claimedAt: row.claimedAt,
  };
}

/** GitHub issue URL built only from stored repository/issue columns. */
function issueUrl(owner: string, name: string, number: number): string {
  return `https://github.com/${owner}/${name}/issues/${number}`;
}

/**
 * Start (or restart) a claim on an open issue in a repository that is both
 * approved in review and listed for publication.
 *
 * Order inside the transaction: lock user -> share-lock issue+repo -> return
 * an already-active claim unchanged (before gate/limit) -> reject
 * closed/unlisted/unapproved -> provisional rating gate (rating_state plus
 * source/AI policy) -> active-count limit -> insert or reactivate an abandoned/
 * expired row with rating/points re-frozen from the current issue. Merged/
 * rejected rows are never overwritten. New and reactivated claims leave
 * `difficulty_at_claim` NULL. A `manual_review` rating is rejected outright
 * (not `rating_in_progress`).
 *
 * @example
 * const result = await startClaim(db, {
 *   userId,
 *   issueId,
 *   aiRatingEnabled: false,
 *   now: new Date(),
 * });
 * if (result.kind === "created") result.url; // https://github.com/owner/name/issues/42
 */
export async function startClaim(db: Database, input: StartClaimInput): Promise<StartClaimResult> {
  const parsed = parseInput(startClaimSchema, input);
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, bannedAt: users.bannedAt })
      .from(users)
      .where(eq(users.id, parsed.userId))
      .for("update");
    if (user === undefined) return { kind: "user_not_found" };
    if (user.bannedAt !== null) return { kind: "banned" };

    const [issue] = await tx
      .select({
        id: issues.id,
        number: issues.number,
        state: issues.state,
        rating: issues.rating,
        ratingSource: issues.ratingSource,
        ratingState: issues.ratingState,
        firstSyncedAt: issues.createdAt,
        repoOwner: repos.owner,
        repoName: repos.name,
        repoStatus: repos.status,
        repoReviewState: repos.reviewState,
      })
      .from(issues)
      .innerJoin(repos, eq(issues.repoId, repos.id))
      .where(eq(issues.id, parsed.issueId))
      .for("share");
    if (issue === undefined) return { kind: "issue_not_found" };
    if (issue.state !== "open") return { kind: "closed" };
    if (issue.repoStatus !== "listed" || issue.repoReviewState !== "approved") {
      return { kind: "repo_unlisted", repoStatus: issue.repoStatus };
    }

    const [existing] = await tx
      .select()
      .from(claims)
      .where(and(eq(claims.userId, parsed.userId), eq(claims.issueId, parsed.issueId)))
      .for("update");

    const url = issueUrl(issue.repoOwner, issue.repoName, issue.number);
    if (existing !== undefined) {
      if (existing.status === "active") {
        return { kind: "existing", claim: toClaimRecord(existing), url };
      }
      if (existing.status === "merged" || existing.status === "rejected") {
        return { kind: "duplicate_inactive", status: existing.status };
      }
    }

    const gate = claimRatingGate({
      ratingSource: issue.ratingSource,
      ratingState: issue.ratingState,
      aiRatingEnabled: parsed.aiRatingEnabled,
      firstSyncedAtMs: issue.firstSyncedAt.getTime(),
      nowMs: parsed.now.getTime(),
    });
    if (!gate.allowed) {
      if (!gate.ratingInProgress) {
        return { kind: "manual_review", reasons: gate.reasons };
      }
      return { kind: "rating_in_progress", reasons: gate.reasons };
    }

    const [countRow] = await tx
      .select({ activeCount: sql<number>`count(*)::int` })
      .from(claims)
      .where(and(eq(claims.userId, parsed.userId), eq(claims.status, "active")));
    const activeCount = countRow?.activeCount ?? 0;
    if (activeCount >= MAX_ACTIVE_CLAIMS_PER_USER) {
      return { kind: "limit_reached", limit: MAX_ACTIVE_CLAIMS_PER_USER };
    }

    const points = pointsForRating(issue.rating);
    if (existing !== undefined) {
      const [reactivated] = await tx
        .update(claims)
        .set({
          status: "active",
          claimedAt: parsed.now,
          ratingAtClaim: issue.rating,
          pointsAtClaim: points,
          difficultyAtClaim: null,
          resolvedPrNodeId: null,
        })
        .where(eq(claims.id, existing.id))
        .returning();
      if (reactivated === undefined) {
        throw new Error("Claim reactivation returned no row");
      }
      return { kind: "reactivated", claim: toClaimRecord(reactivated), url };
    }

    const [created] = await tx
      .insert(claims)
      .values({
        userId: parsed.userId,
        issueId: parsed.issueId,
        status: "active",
        claimedAt: parsed.now,
        ratingAtClaim: issue.rating,
        pointsAtClaim: points,
        difficultyAtClaim: null,
      })
      .returning();
    if (created === undefined) {
      throw new Error("Claim insert returned no row");
    }
    return { kind: "created", claim: toClaimRecord(created), url };
  });
}

/**
 * Abandon the user's active claim on an issue. Frozen rating/points and
 * `claimed_at` are left untouched and no ledger row is written. Abandoning an
 * already-abandoned claim is idempotent success; merged, rejected or expired
 * rows are a conflict.
 */
export async function abandonClaim(
  db: Database,
  input: ClaimTargetInput,
): Promise<AbandonClaimResult> {
  const parsed = parseInput(claimTargetSchema, input);
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, bannedAt: users.bannedAt })
      .from(users)
      .where(eq(users.id, parsed.userId))
      .for("update");
    if (user === undefined) return { kind: "user_not_found" };
    if (user.bannedAt !== null) return { kind: "banned" };

    const [claim] = await tx
      .select()
      .from(claims)
      .where(and(eq(claims.userId, parsed.userId), eq(claims.issueId, parsed.issueId)))
      .for("update");
    if (claim === undefined) return { kind: "not_found" };

    if (claim.status === "abandoned") {
      return { kind: "already_abandoned", claim: toClaimRecord(claim) };
    }
    if (claim.status === "active") {
      const [abandoned] = await tx
        .update(claims)
        .set({ status: "abandoned" })
        .where(eq(claims.id, claim.id))
        .returning();
      if (abandoned === undefined) {
        throw new Error("Claim abandon returned no row");
      }
      return { kind: "abandoned", claim: toClaimRecord(abandoned) };
    }
    return { kind: "conflict", status: claim.status };
  });
}

/** Issue IDs the user currently holds an active claim on, sorted for stable UI state. */
export async function listActiveClaimIssueIds(
  db: Database,
  input: ListActiveClaimIssueIdsInput,
): Promise<string[]> {
  const { userId } = parseInput(listActiveClaimsSchema, input);
  const rows = await db
    .select({ issueId: claims.issueId })
    .from(claims)
    .where(and(eq(claims.userId, userId), eq(claims.status, "active")))
    .orderBy(claims.issueId);
  return rows.map((row) => row.issueId);
}
