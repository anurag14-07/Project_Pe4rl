import {
  type AwardBlockCode,
  awardForMergedPr,
  CLAIM_EXPIRY_MS,
  CLAIM_FAST_LANE_MS,
  MS_PER_DAY,
  REVERSAL_CAUSES,
  type ReversalCause,
  renderPointsAwardedEmail,
  reverseAward,
} from "@osquest/core";
import { and, asc, desc, eq, gte, isNull, lt, lte, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { auditLog, claims, issues, pointEvents, repoMaintainers, repos, users } from "../schema";
import { decodeCursor, encodeCursor, parseInput, UUID_REGEX } from "./cursor";
import {
  insertNotificationEmail,
  insertUserNotification,
  trimSiteUrl,
} from "./notification-outbox";

/**
 * Worker-side claim verification persistence helpers (Part 07).
 *
 * Transaction boundaries:
 * - `awardMergedClaim` locks the claim row FOR UPDATE, recomputes the award
 *   from the frozen claim row via packages/core, inserts the ledger row with
 *   ON CONFLICT DO NOTHING and marks the claim merged in the same transaction.
 *   Concurrent verifies of the same claim serialize on the row lock, then see
 *   `status = 'merged'` and return `already_awarded`; the unique index on
 *   (user_id, pr_node_id, reason) is the final backstop.
 * - `rejectClaim` / `reverseAwardForClaim` lock the claim row too so status
 *   changes and ledger inserts stay atomic and idempotent.
 * - `expireStaleClaims` is a single conditional UPDATE; a repeated run updates
 *   zero rows.
 */

const uuidSchema = z.string().regex(UUID_REGEX);
const validDateSchema = z
  .date()
  .refine((value) => !Number.isNaN(value.getTime()), "must be a valid Date");
const nonEmptyText = z.string().trim().min(1);
const nonNegativeInt = z.number().int().min(0);
const positiveInt = z.number().int().positive();

export type ClaimStatus = "active" | "merged" | "abandoned" | "expired" | "rejected";

/** Reason code stored on claims expired by the hourly expire-claims job. */
export const CLAIM_EXPIRED_REASON = "stale_no_linked_pr";

/** Machine-readable reason stored when a merged PR lacks a mergedBy login. */
export const CLAIM_REJECTED_MERGED_BY_UNKNOWN = "merged_by_unknown";

// ---------------------------------------------------------------------------
// Verification user selection
// ---------------------------------------------------------------------------

const listVerificationUsersSchema = z
  .object({
    now: validDateSchema,
    fastLane: z.boolean(),
    limit: z.number().int().min(1).max(500),
  })
  .strict();
export type ListVerificationUsersInput = z.input<typeof listVerificationUsersSchema>;

export interface VerificationUser {
  readonly userId: string;
  readonly login: string;
  readonly claimsCheckedAt: Date | null;
}

/**
 * Users with at least one active claim, non-banned, oldest `claims_checked_at`
 * first (never-checked users first; userId breaks ties). `fastLane` narrows to
 * users who have an active claim created within the last 24 hours.
 */
export async function listVerificationUsers(
  db: Database,
  input: ListVerificationUsersInput,
): Promise<VerificationUser[]> {
  const parsed = parseInput(listVerificationUsersSchema, input);
  const fastLaneCutoff = new Date(parsed.now.getTime() - CLAIM_FAST_LANE_MS);

  const activeClaimCondition = sql`EXISTS (
    SELECT 1 FROM ${claims} c
    WHERE c.user_id = ${users.id}
      AND c.status = 'active'::claim_status
      ${
        parsed.fastLane
          ? sql`AND c.claimed_at >= ${fastLaneCutoff.toISOString()}::timestamptz`
          : sql``
      }
  )`;

  const rows = await db
    .select({
      userId: users.id,
      login: users.login,
      claimsCheckedAt: users.claimsCheckedAt,
    })
    .from(users)
    .where(and(isNull(users.bannedAt), activeClaimCondition))
    .orderBy(sql`${users.claimsCheckedAt} ASC NULLS FIRST`, asc(users.id))
    .limit(parsed.limit);
  return rows;
}

// ---------------------------------------------------------------------------
// Active claims for a user
// ---------------------------------------------------------------------------

const userIdInputSchema = z.object({ userId: uuidSchema }).strict();
export type UserIdInput = z.input<typeof userIdInputSchema>;

export interface VerifiableClaim {
  readonly claimId: string;
  readonly issueId: string;
  readonly claimedAt: Date;
  readonly ratingAtClaim: number;
  readonly pointsAtClaim: number;
  readonly issueNumber: number;
  readonly issueTitle: string;
  readonly issueNodeId: string;
  readonly issueState: "open" | "closed";
  readonly repoId: string;
  readonly repoOwner: string;
  readonly repoName: string;
  readonly repoFullName: string;
}

/** Active claims for one user with the issue/repository facts needed by qualification. */
export async function listActiveClaimsForUser(
  db: Database,
  input: UserIdInput,
): Promise<VerifiableClaim[]> {
  const { userId } = parseInput(userIdInputSchema, input);
  const rows = await db
    .select({
      claimId: claims.id,
      issueId: claims.issueId,
      claimedAt: claims.claimedAt,
      ratingAtClaim: claims.ratingAtClaim,
      pointsAtClaim: claims.pointsAtClaim,
      issueNumber: issues.number,
      issueTitle: issues.title,
      issueNodeId: issues.nodeId,
      issueState: issues.state,
      repoId: repos.id,
      repoOwner: repos.owner,
      repoName: repos.name,
      repoFullName: repos.fullName,
    })
    .from(claims)
    .innerJoin(issues, eq(claims.issueId, issues.id))
    .innerJoin(repos, eq(issues.repoId, repos.id))
    .where(and(eq(claims.userId, userId), eq(claims.status, "active")))
    .orderBy(asc(claims.claimedAt), asc(claims.id));
  return rows;
}

const markCheckedSchema = z.object({ userId: uuidSchema, now: validDateSchema }).strict();
export type MarkUserClaimsCheckedInput = z.input<typeof markCheckedSchema>;

/** Record when verify-claims last checked this user. Returns false if the user vanished. */
export async function markUserClaimsChecked(
  db: Database,
  input: MarkUserClaimsCheckedInput,
): Promise<boolean> {
  const parsed = parseInput(markCheckedSchema, input);
  const updated = await db
    .update(users)
    .set({ claimsCheckedAt: parsed.now })
    .where(eq(users.id, parsed.userId))
    .returning({ id: users.id });
  return updated.length > 0;
}

// ---------------------------------------------------------------------------
// Award / reject a merged PR
// ---------------------------------------------------------------------------

const awardMergedClaimSchema = z
  .object({
    claimId: uuidSchema,
    userId: uuidSchema,
    prNodeId: nonEmptyText.max(256),
    prNumber: positiveInt,
    prUrl: nonEmptyText.max(1000),
    prAuthor: nonEmptyText.max(100),
    mergedBy: nonEmptyText.max(100),
    mergedAt: validDateSchema,
    additions: nonNegativeInt,
    deletions: nonNegativeInt,
    touchesTests: z.boolean(),
    now: validDateSchema,
    /** Public site origin used to render optional notification emails. */
    siteUrl: z.string().url().optional(),
  })
  .strict();
export type AwardMergedClaimInput = z.input<typeof awardMergedClaimSchema>;

export type AwardMergedClaimResult =
  | {
      readonly kind: "awarded";
      readonly claimId: string;
      readonly eventId: string;
      readonly points: number;
      readonly reasons: readonly string[];
    }
  | {
      readonly kind: "already_awarded";
      readonly claimId: string;
      readonly eventId: string | null;
      readonly points: number | null;
    }
  | {
      readonly kind: "rejected";
      readonly claimId: string;
      readonly reasonCode: AwardBlockCode;
      readonly reasons: readonly string[];
    }
  | { readonly kind: "claim_not_found" }
  | { readonly kind: "claim_not_active"; readonly claimId: string; readonly status: ClaimStatus }
  | { readonly kind: "user_not_found" }
  | { readonly kind: "user_banned" }
  | { readonly kind: "issue_not_found" };

function monthWindowUtc(now: Date): { start: Date; end: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end };
}

/**
 * Award a verified merged PR for an active claim inside one transaction.
 *
 * Order: lock claim -> verify active/not banned -> load issue, repo and
 * maintainers -> compute this month's points already awarded to the user in
 * the repo -> call packages/core awardForMergedPr with the frozen
 * points_at_claim -> insert point_events (ON CONFLICT DO NOTHING on
 * user_id/pr_node_id/reason) and mark the claim merged with the resolved PR
 * fields; or, when core blocks the award, mark the claim rejected with the
 * block code in `status_reason` and write an audit_log entry.
 *
 * @example
 * const result = await awardMergedClaim(db, { claimId, userId, prNodeId: "PR_1", ... });
 */
export async function awardMergedClaim(
  db: Database,
  input: AwardMergedClaimInput,
): Promise<AwardMergedClaimResult> {
  const parsed = parseInput(awardMergedClaimSchema, input);
  return db.transaction(async (tx) => {
    const [claim] = await tx
      .select()
      .from(claims)
      .where(and(eq(claims.id, parsed.claimId), eq(claims.userId, parsed.userId)))
      .for("update");
    if (claim === undefined) return { kind: "claim_not_found" };

    if (claim.status === "merged") {
      const existing = await findAwardEvent(tx, {
        userId: claim.userId,
        prNodeId: parsed.prNodeId,
      });
      if (claim.resolvedPrNodeId === parsed.prNodeId || existing !== null) {
        return {
          kind: "already_awarded",
          claimId: claim.id,
          eventId: existing?.id ?? null,
          points: existing?.points ?? null,
        };
      }
      return { kind: "claim_not_active", claimId: claim.id, status: claim.status };
    }
    if (claim.status !== "active") {
      return { kind: "claim_not_active", claimId: claim.id, status: claim.status };
    }

    const [user] = await tx
      .select({
        id: users.id,
        bannedAt: users.bannedAt,
        login: users.login,
        email: users.email,
        emailNotifications: users.emailNotifications,
      })
      .from(users)
      .where(eq(users.id, claim.userId));
    if (user === undefined) return { kind: "user_not_found" };
    if (user.bannedAt !== null) return { kind: "user_banned" };

    const [issueRow] = await tx
      .select({
        id: issues.id,
        repoId: issues.repoId,
        repoOwner: repos.owner,
        repoName: repos.name,
        repoFullName: repos.fullName,
        repoStars: repos.stars,
        repoLanguage: repos.primaryLanguage,
        repoCreatedAt: repos.githubCreatedAt,
        repoListedAt: repos.listedAt,
      })
      .from(issues)
      .innerJoin(repos, eq(issues.repoId, repos.id))
      .where(eq(issues.id, claim.issueId));
    if (issueRow === undefined) return { kind: "issue_not_found" };

    const maintainers = await tx
      .select({ login: repoMaintainers.githubLogin })
      .from(repoMaintainers)
      .where(eq(repoMaintainers.repoId, issueRow.repoId));

    const { start, end } = monthWindowUtc(parsed.now);
    const usageResult = await tx.execute<{ used: string }>(sql`
      SELECT COALESCE(SUM(pe.points), 0)::bigint::text AS used
      FROM point_events pe
      JOIN claims c ON c.id = pe.claim_id
      JOIN issues i ON i.id = c.issue_id
      WHERE pe.user_id = ${claim.userId}::uuid
        AND i.repo_id = ${issueRow.repoId}::uuid
        AND pe.created_at >= ${start.toISOString()}::timestamptz
        AND pe.created_at < ${end.toISOString()}::timestamptz
    `);
    const usedRaw = usageResult.rows[0]?.used ?? "0";
    const userMonthlyPointsInRepo = Number.parseInt(usedRaw, 10);
    const monthlyUsage = Number.isSafeInteger(userMonthlyPointsInRepo)
      ? userMonthlyPointsInRepo
      : 0;

    const repoCreatedAt = issueRow.repoCreatedAt ?? issueRow.repoListedAt ?? parsed.mergedAt;
    const repoAgeDays = Math.max(0, (parsed.now.getTime() - repoCreatedAt.getTime()) / MS_PER_DAY);

    const award = awardForMergedPr({
      pointsAtClaim: claim.pointsAtClaim,
      prAdditions: parsed.additions,
      prDeletions: parsed.deletions,
      touchesTests: parsed.touchesTests,
      prAuthor: parsed.prAuthor,
      repoOwner: issueRow.repoOwner,
      mergedBy: parsed.mergedBy,
      repoMaintainers: maintainers.map((row) => row.login),
      repoStars: issueRow.repoStars,
      repoAgeDays,
      userMonthlyPointsInRepo: monthlyUsage,
      monthlyRepoCap: null,
    });

    if (award.blocked !== undefined) {
      const reasonCode = award.blocked.code;
      await tx
        .update(claims)
        .set({
          status: "rejected",
          statusReason: reasonCode,
          resolvedPrNodeId: parsed.prNodeId,
          resolvedPrUrl: parsed.prUrl,
          resolvedPrNumber: parsed.prNumber,
        })
        .where(eq(claims.id, claim.id));
      await tx.insert(auditLog).values({
        actorId: null,
        action: "claim.rejected",
        target: claim.id,
        meta: {
          reasonCode,
          reasons: award.reasons,
          prNodeId: parsed.prNodeId,
          prNumber: parsed.prNumber,
          prUrl: parsed.prUrl,
          userId: claim.userId,
          issueId: claim.issueId,
          source: "verify-claims",
        },
        createdAt: parsed.now,
      });
      return { kind: "rejected", claimId: claim.id, reasonCode, reasons: award.reasons };
    }

    const inserted = await tx
      .insert(pointEvents)
      .values({
        userId: claim.userId,
        claimId: claim.id,
        prNodeId: parsed.prNodeId,
        prUrl: parsed.prUrl,
        points: award.points,
        reason: "merged_pr",
        meta: {
          kind: "merged_pr_award",
          claimId: claim.id,
          issueId: claim.issueId,
          repoFullName: issueRow.repoFullName,
          repoLanguage: issueRow.repoLanguage,
          repoStars: issueRow.repoStars,
          repoListedAt: issueRow.repoListedAt?.toISOString() ?? null,
          ratingAtClaim: claim.ratingAtClaim,
          prNumber: parsed.prNumber,
          prAuthor: parsed.prAuthor.trim().toLowerCase(),
          mergedBy: parsed.mergedBy.trim().toLowerCase(),
          mergedAt: parsed.mergedAt.toISOString(),
          pointsAtClaim: claim.pointsAtClaim,
          monthlyPointsInRepoBefore: monthlyUsage,
          reasons: award.reasons,
        },
        createdAt: parsed.now,
      })
      .onConflictDoNothing({
        target: [pointEvents.userId, pointEvents.prNodeId, pointEvents.reason],
      })
      .returning({ id: pointEvents.id });

    if (inserted[0] !== undefined) {
      const eventId = inserted[0].id;
      await tx
        .update(claims)
        .set({
          status: "merged",
          resolvedPrNodeId: parsed.prNodeId,
          resolvedPrUrl: parsed.prUrl,
          resolvedPrNumber: parsed.prNumber,
          statusReason: null,
        })
        .where(eq(claims.id, claim.id));
      await insertUserNotification(tx, {
        userId: claim.userId,
        kind: "points_awarded",
        dedupeKey: `points_awarded:${eventId}`,
        title: `+${award.points} points`,
        body: `Merged PR #${parsed.prNumber} in ${issueRow.repoFullName} earned ${award.points} points.`,
        href: "/points",
        payload: {
          eventId,
          claimId: claim.id,
          points: award.points,
          repoFullName: issueRow.repoFullName,
          prNumber: parsed.prNumber,
          prUrl: parsed.prUrl,
        },
        createdAt: parsed.now,
      });
      if (parsed.siteUrl !== undefined && user.email !== null && user.emailNotifications) {
        const rendered = renderPointsAwardedEmail({
          login: user.login,
          points: award.points,
          repoFullName: issueRow.repoFullName,
          prNumber: parsed.prNumber,
          pointsUrl: `${trimSiteUrl(parsed.siteUrl)}/points`,
        });
        await insertNotificationEmail(tx, {
          key: `points_awarded:${eventId}`,
          kind: "points_awarded",
          recipient: user.email,
          rendered,
        });
      }
      return {
        kind: "awarded",
        claimId: claim.id,
        eventId,
        points: award.points,
        reasons: award.reasons,
      };
    }

    // Unique conflict: the user already has a merged_pr event for this PR.
    // Treat the conflict as success and make sure the claim reflects it.
    const existing = await findAwardEvent(tx, {
      userId: claim.userId,
      prNodeId: parsed.prNodeId,
    });
    await tx
      .update(claims)
      .set({
        status: "merged",
        resolvedPrNodeId: parsed.prNodeId,
        resolvedPrUrl: parsed.prUrl,
        resolvedPrNumber: parsed.prNumber,
        statusReason: null,
      })
      .where(eq(claims.id, claim.id));
    return {
      kind: "already_awarded",
      claimId: claim.id,
      eventId: existing?.id ?? null,
      points: existing?.points ?? null,
    };
  });
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function findAwardEvent(
  tx: Tx,
  input: { userId: string; prNodeId: string },
): Promise<{ id: string; points: number } | null> {
  const [row] = await tx
    .select({ id: pointEvents.id, points: pointEvents.points })
    .from(pointEvents)
    .where(
      and(
        eq(pointEvents.userId, input.userId),
        eq(pointEvents.prNodeId, input.prNodeId),
        eq(pointEvents.reason, "merged_pr"),
      ),
    )
    .limit(1);
  return row ?? null;
}

const rejectClaimSchema = z
  .object({
    claimId: uuidSchema,
    userId: uuidSchema,
    reasonCode: nonEmptyText.max(64),
    prNodeId: nonEmptyText.max(256),
    prNumber: positiveInt,
    prUrl: nonEmptyText.max(1000),
    reasons: z.array(z.string().trim().min(1).max(1000)).max(20).optional(),
    now: validDateSchema,
  })
  .strict();
export type RejectClaimInput = z.input<typeof rejectClaimSchema>;

export type RejectClaimResult =
  | { readonly kind: "rejected"; readonly claimId: string; readonly reasonCode: string }
  | {
      readonly kind: "already_rejected";
      readonly claimId: string;
      readonly reasonCode: string | null;
    }
  | { readonly kind: "claim_not_found" }
  | { readonly kind: "claim_not_active"; readonly claimId: string; readonly status: ClaimStatus };

/**
 * Reject an active claim for a reason code that is decided before calling
 * core awarding (for example a merged PR without a mergedBy login). Idempotent
 * when the claim is already rejected with the same or any reason code.
 */
export async function rejectClaim(
  db: Database,
  input: RejectClaimInput,
): Promise<RejectClaimResult> {
  const parsed = parseInput(rejectClaimSchema, input);
  return db.transaction(async (tx) => {
    const [claim] = await tx
      .select()
      .from(claims)
      .where(and(eq(claims.id, parsed.claimId), eq(claims.userId, parsed.userId)))
      .for("update");
    if (claim === undefined) return { kind: "claim_not_found" };
    if (claim.status === "rejected") {
      return { kind: "already_rejected", claimId: claim.id, reasonCode: claim.statusReason };
    }
    if (claim.status !== "active") {
      return { kind: "claim_not_active", claimId: claim.id, status: claim.status };
    }
    await tx
      .update(claims)
      .set({
        status: "rejected",
        statusReason: parsed.reasonCode,
        resolvedPrNodeId: parsed.prNodeId,
        resolvedPrUrl: parsed.prUrl,
        resolvedPrNumber: parsed.prNumber,
      })
      .where(eq(claims.id, claim.id));
    await tx.insert(auditLog).values({
      actorId: null,
      action: "claim.rejected",
      target: claim.id,
      meta: {
        reasonCode: parsed.reasonCode,
        reasons: parsed.reasons ?? [],
        prNodeId: parsed.prNodeId,
        prNumber: parsed.prNumber,
        prUrl: parsed.prUrl,
        userId: claim.userId,
        issueId: claim.issueId,
        source: "verify-claims",
      },
      createdAt: parsed.now,
    });
    return { kind: "rejected", claimId: claim.id, reasonCode: parsed.reasonCode };
  });
}

// ---------------------------------------------------------------------------
// Expiry
// ---------------------------------------------------------------------------

const expireInputSchema = z.object({ now: validDateSchema }).strict();
export type ExpireStaleClaimsInput = z.input<typeof expireInputSchema>;

export interface ExpireStaleClaimsResult {
  readonly expiredCount: number;
  readonly claimIds: readonly string[];
}

/**
 * Move active claims older than CLAIM_EXPIRY_DAYS (30 days) to expired with
 * the CLAIM_EXPIRED_REASON code. One conditional UPDATE; re-running is a no-op.
 */
export async function expireStaleClaims(
  db: Database,
  input: ExpireStaleClaimsInput,
): Promise<ExpireStaleClaimsResult> {
  const parsed = parseInput(expireInputSchema, input);
  const cutoff = new Date(parsed.now.getTime() - CLAIM_EXPIRY_MS);
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(claims)
      .set({ status: "expired", statusReason: CLAIM_EXPIRED_REASON })
      .where(and(eq(claims.status, "active"), lte(claims.claimedAt, cutoff)))
      .returning({ id: claims.id });
    return { expiredCount: rows.length, claimIds: rows.map((row) => row.id) };
  });
}

// ---------------------------------------------------------------------------
// Reversals
// ---------------------------------------------------------------------------

const listReversalCandidatesSchema = z
  .object({
    since: validDateSchema,
    limit: z.number().int().min(1).max(500),
    cursor: z.string().min(1).max(2000).optional(),
  })
  .strict();
export type ListReversalCandidatesInput = z.input<typeof listReversalCandidatesSchema>;

const reversalCursorSchema = z
  .object({
    updatedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value))),
    claimId: uuidSchema,
  })
  .strict();

export interface ReversalCandidate {
  readonly claimId: string;
  readonly userId: string;
  readonly userLogin: string;
  readonly issueId: string;
  readonly issueNumber: number;
  readonly issueState: "open" | "closed";
  readonly repoOwner: string;
  readonly repoName: string;
  readonly repoFullName: string;
  readonly prNodeId: string;
  readonly prUrl: string;
  readonly prNumber: number | null;
  readonly pointsAtClaim: number;
  readonly mergedAt: Date;
}

/**
 * Merged claims whose claim row was last updated at/after `since` (the
 * worker passes 60 days ago) and that do not yet have a `revert` ledger entry
 * for their resolved PR. Keyset-paginated by (updated_at DESC, id DESC).
 */
export async function listReversalCandidates(
  db: Database,
  input: ListReversalCandidatesInput,
): Promise<{ items: ReversalCandidate[]; nextCursor: string | null }> {
  const parsed = parseInput(listReversalCandidatesSchema, input);
  const cursor =
    parsed.cursor === undefined ? null : decodeCursor(parsed.cursor, reversalCursorSchema);

  const alreadyReversed = sql`NOT EXISTS (
    SELECT 1 FROM ${pointEvents} pe
    WHERE pe.user_id = ${claims.userId}
      AND pe.pr_node_id = ${claims.resolvedPrNodeId}
      AND pe.reason = 'revert'::point_reason
  )`;

  const conditions: SQL[] = [
    eq(claims.status, "merged"),
    gte(claims.updatedAt, parsed.since),
    alreadyReversed,
  ];
  if (cursor !== null) {
    const cursorDate = new Date(cursor.updatedAt);
    const keyset = or(
      lt(claims.updatedAt, cursorDate),
      and(eq(claims.updatedAt, cursorDate), lt(claims.id, cursor.claimId)),
    );
    if (keyset !== undefined) {
      conditions.push(keyset);
    }
  }

  const rows = await db
    .select({
      claimId: claims.id,
      userId: claims.userId,
      userLogin: users.login,
      issueId: claims.issueId,
      issueNumber: issues.number,
      issueState: issues.state,
      repoOwner: repos.owner,
      repoName: repos.name,
      repoFullName: repos.fullName,
      prNodeId: claims.resolvedPrNodeId,
      prUrl: claims.resolvedPrUrl,
      prNumber: claims.resolvedPrNumber,
      pointsAtClaim: claims.pointsAtClaim,
      mergedAt: claims.updatedAt,
    })
    .from(claims)
    .innerJoin(users, eq(claims.userId, users.id))
    .innerJoin(issues, eq(claims.issueId, issues.id))
    .innerJoin(repos, eq(issues.repoId, repos.id))
    .where(and(...conditions))
    .orderBy(desc(claims.updatedAt), desc(claims.id))
    .limit(parsed.limit + 1);

  const pageRows = rows.slice(0, parsed.limit);
  const last = pageRows.at(-1);
  const nextCursor =
    rows.length > parsed.limit && last !== undefined
      ? encodeCursor({ updatedAt: last.mergedAt.toISOString(), claimId: last.claimId })
      : null;

  return {
    items: pageRows
      .filter(
        (row): row is typeof row & { prNodeId: string; prUrl: string } =>
          row.prNodeId !== null && row.prUrl !== null,
      )
      .map((row) => ({
        claimId: row.claimId,
        userId: row.userId,
        userLogin: row.userLogin,
        issueId: row.issueId,
        issueNumber: row.issueNumber,
        issueState: row.issueState,
        repoOwner: row.repoOwner,
        repoName: row.repoName,
        repoFullName: row.repoFullName,
        prNodeId: row.prNodeId,
        prUrl: row.prUrl,
        prNumber: row.prNumber,
        pointsAtClaim: row.pointsAtClaim,
        mergedAt: row.mergedAt,
      })),
    nextCursor,
  };
}

const reverseClaimSchema = z
  .object({
    claimId: uuidSchema,
    cause: z.enum(REVERSAL_CAUSES),
    now: validDateSchema,
  })
  .strict();
export type ReverseAwardForClaimInput = z.input<typeof reverseClaimSchema>;

export type ReverseAwardForClaimResult =
  | {
      readonly kind: "reversed";
      readonly claimId: string;
      readonly eventId: string;
      readonly points: number;
      readonly cause: ReversalCause;
    }
  | { readonly kind: "already_reversed"; readonly claimId: string; readonly eventId: string | null }
  | { readonly kind: "not_found" }
  | { readonly kind: "not_merged"; readonly claimId: string; readonly status: ClaimStatus }
  | { readonly kind: "no_award"; readonly claimId: string };

/**
 * Write one negative `revert` ledger row for a merged claim whose PR was
 * reverted or whose closing issue was reopened. The reversal amount is the
 * actual awarded `merged_pr` event points (never the frozen claim value).
 * Idempotent via the unique (user_id, pr_node_id, reason) index.
 */
export async function reverseAwardForClaim(
  db: Database,
  input: ReverseAwardForClaimInput,
): Promise<ReverseAwardForClaimResult> {
  const parsed = parseInput(reverseClaimSchema, input);
  return db.transaction(async (tx) => {
    const [claim] = await tx
      .select()
      .from(claims)
      .where(eq(claims.id, parsed.claimId))
      .for("update");
    if (claim === undefined) return { kind: "not_found" };
    if (claim.status !== "merged") {
      return { kind: "not_merged", claimId: claim.id, status: claim.status };
    }
    if (claim.resolvedPrNodeId === null) {
      return { kind: "no_award", claimId: claim.id };
    }

    const [original] = await tx
      .select({
        id: pointEvents.id,
        points: pointEvents.points,
        reason: pointEvents.reason,
        prUrl: pointEvents.prUrl,
      })
      .from(pointEvents)
      .where(
        and(
          eq(pointEvents.userId, claim.userId),
          eq(pointEvents.prNodeId, claim.resolvedPrNodeId),
          eq(pointEvents.reason, "merged_pr"),
        ),
      )
      .limit(1);
    if (original === undefined) return { kind: "no_award", claimId: claim.id };

    const existing = await findRevertEvent(tx, {
      userId: claim.userId,
      prNodeId: claim.resolvedPrNodeId,
    });
    if (existing !== null) {
      return { kind: "already_reversed", claimId: claim.id, eventId: existing.id };
    }

    const reversal = reverseAward({
      points: original.points,
      reason: "merged_pr",
      prNodeId: claim.resolvedPrNodeId,
      prUrl: claim.resolvedPrUrl ?? original.prUrl,
      claimId: claim.id,
      originalEventId: original.id,
      cause: parsed.cause,
    });

    const inserted = await tx
      .insert(pointEvents)
      .values({
        userId: claim.userId,
        claimId: claim.id,
        prNodeId: reversal.prNodeId,
        prUrl: reversal.prUrl,
        points: reversal.points,
        reason: reversal.reason,
        meta: reversal.meta,
        createdAt: parsed.now,
      })
      .onConflictDoNothing({
        target: [pointEvents.userId, pointEvents.prNodeId, pointEvents.reason],
      })
      .returning({ id: pointEvents.id });

    if (inserted[0] === undefined) {
      const conflictExisting = await findRevertEvent(tx, {
        userId: claim.userId,
        prNodeId: claim.resolvedPrNodeId,
      });
      return {
        kind: "already_reversed",
        claimId: claim.id,
        eventId: conflictExisting?.id ?? null,
      };
    }

    await tx.insert(auditLog).values({
      actorId: null,
      action: "claim.award_reversed",
      target: claim.id,
      meta: {
        cause: parsed.cause,
        reversalEventId: inserted[0].id,
        originalEventId: original.id,
        prNodeId: reversal.prNodeId,
        points: reversal.points,
        source: "detect-reversals",
      },
      createdAt: parsed.now,
    });

    return {
      kind: "reversed",
      claimId: claim.id,
      eventId: inserted[0].id,
      points: reversal.points,
      cause: parsed.cause,
    };
  });
}

async function findRevertEvent(
  tx: Tx,
  input: { userId: string; prNodeId: string },
): Promise<{ id: string } | null> {
  const [row] = await tx
    .select({ id: pointEvents.id })
    .from(pointEvents)
    .where(
      and(
        eq(pointEvents.userId, input.userId),
        eq(pointEvents.prNodeId, input.prNodeId),
        eq(pointEvents.reason, "revert"),
      ),
    )
    .limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Anti-abuse hooks
// ---------------------------------------------------------------------------

const listMergeEventsSchema = z
  .object({
    userId: uuidSchema,
    login: nonEmptyText.max(100),
    since: validDateSchema,
  })
  .strict();
export type ListMergeEventsForAbuseInput = z.input<typeof listMergeEventsSchema>;

export interface AbuseMergeEvent {
  readonly eventId: string;
  readonly userId: string;
  readonly points: number;
  readonly createdAt: Date;
  readonly prAuthor: string | null;
  readonly mergedBy: string | null;
}

/**
 * Merged-PR ledger events since `since` that are relevant to anti-abuse checks
 * for one user: the user's own awards (burst farming) plus awards where the
 * user appears as PR author or merger (reciprocal pairs), read from
 * `point_events.meta`.
 */
export async function listMergeEventsForAbuse(
  db: Database,
  input: ListMergeEventsForAbuseInput,
): Promise<AbuseMergeEvent[]> {
  const parsed = parseInput(listMergeEventsSchema, input);
  const login = parsed.login.trim().toLowerCase();
  const rows = await db
    .select({
      eventId: pointEvents.id,
      userId: pointEvents.userId,
      points: pointEvents.points,
      createdAt: pointEvents.createdAt,
      prAuthor: sql<string | null>`${pointEvents.meta}->>'prAuthor'`,
      mergedBy: sql<string | null>`${pointEvents.meta}->>'mergedBy'`,
    })
    .from(pointEvents)
    .where(
      and(
        eq(pointEvents.reason, "merged_pr"),
        gte(pointEvents.createdAt, parsed.since),
        or(
          eq(pointEvents.userId, parsed.userId),
          sql`lower(${pointEvents.meta}->>'prAuthor') = ${login}`,
          sql`lower(${pointEvents.meta}->>'mergedBy') = ${login}`,
        ),
      ),
    )
    .orderBy(asc(pointEvents.createdAt), asc(pointEvents.id));
  return rows;
}

const recordAbuseFlagSchema = z
  .object({
    userId: uuidSchema,
    reason: nonEmptyText.max(100),
    details: z.record(z.string(), z.unknown()).optional(),
    now: validDateSchema,
  })
  .strict();
export type RecordAbuseFlagInput = z.input<typeof recordAbuseFlagSchema>;

export type RecordAbuseFlagResult =
  | { readonly kind: "flagged"; readonly alreadyFlagged: boolean }
  | { readonly kind: "user_not_found" };

/**
 * Flag a user for admin review (never auto-ban) and append an audit_log entry.
 * Repeated flags accumulate distinct reason codes in `abuse_flag_reason` and
 * keep the first `abuse_flagged_at` timestamp.
 */
export async function recordAbuseFlag(
  db: Database,
  input: RecordAbuseFlagInput,
): Promise<RecordAbuseFlagResult> {
  const parsed = parseInput(recordAbuseFlagSchema, input);
  const reason = parsed.reason.trim();
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({
        id: users.id,
        abuseFlaggedAt: users.abuseFlaggedAt,
        abuseFlagReason: users.abuseFlagReason,
      })
      .from(users)
      .where(eq(users.id, parsed.userId))
      .for("update");
    if (user === undefined) return { kind: "user_not_found" };

    const existingReasons = (user.abuseFlagReason ?? "")
      .split(";")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    const alreadyFlagged = user.abuseFlaggedAt !== null;
    const nextReasons = existingReasons.includes(reason)
      ? existingReasons
      : [...existingReasons, reason];
    const nextReason = nextReasons.join(";");
    const nextFlaggedAt = user.abuseFlaggedAt ?? parsed.now;

    await tx
      .update(users)
      .set({ abuseFlaggedAt: nextFlaggedAt, abuseFlagReason: nextReason })
      .where(eq(users.id, user.id));

    await tx.insert(auditLog).values({
      actorId: null,
      action: "user.abuse_flagged",
      target: user.id,
      meta: {
        reason,
        details: parsed.details ?? {},
        alreadyFlagged,
        source: "anti-abuse",
      },
      createdAt: parsed.now,
    });

    return { kind: "flagged", alreadyFlagged };
  });
}
