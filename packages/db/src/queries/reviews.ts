import { and, eq, gt, isNull, like, lt, notExists, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { auditLog, repoDiscoveryRequestItems, repoIngestionQueue, repos, users } from "../schema";
import { decodeCursor, encodeCursor, InvalidCursorError, parseInput, UUID_REGEX } from "./cursor";
import type { Page } from "./repos";

/**
 * Admin repository review workflow.
 *
 * Review state (`pending | approved | dismissed`) is deliberately separate
 * from publication status (`hidden | listed | removed`). A repository is
 * publicly visible only when it is both `approved` and `listed`. Approving
 * upserts a durable `repo_ingestion_queue` outbox row so ingestion survives
 * worker restarts; dismissing removes any unprocessed outbox row. Every real
 * transition writes an audit_log entry, and repeated identical calls are
 * idempotent no-ops (`kind: "already"`).
 */

const uuidSchema = z.string().regex(UUID_REGEX);
const validDateSchema = z
  .date()
  .refine((value) => !Number.isNaN(value.getTime()), "must be a valid Date");
const reasonSchema = z.string().trim().min(1).max(1000);
const reviewStateSchema = z.enum(["pending", "approved", "dismissed"]);
const repoStatusSchema = z.enum(["listed", "hidden", "removed"]);

export type RepoReviewState = z.infer<typeof reviewStateSchema>;
export type RepoPublicationStatus = z.infer<typeof repoStatusSchema>;

export interface RepoReviewRecord {
  readonly id: string;
  readonly githubId: string;
  readonly nodeId: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly description: string | null;
  readonly summary: string | null;
  readonly primaryLanguage: string | null;
  readonly topics: readonly string[];
  readonly licenseSpdx: string | null;
  readonly stars: number;
  readonly forks: number;
  readonly openIssuesCount: number;
  readonly pushedAt: Date | null;
  readonly githubCreatedAt: Date | null;
  readonly defaultBranch: string;
  readonly isArchived: boolean;
  readonly isFork: boolean;
  readonly status: RepoPublicationStatus;
  readonly reviewState: RepoReviewState;
  readonly approvedBy: string | null;
  readonly approvedAt: Date | null;
  readonly reviewedBy: string | null;
  readonly reviewedAt: Date | null;
  readonly reviewReason: string | null;
  readonly reviewDeferredUntil: Date | null;
  readonly discoveryEvidence: Record<string, unknown>;
  readonly qualityGateStatus: "pass" | "fail" | "unknown";
  readonly listedAt: Date | null;
  readonly lastSyncedAt: Date | null;
  readonly trendingScore: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function toRepoReviewRecord(row: typeof repos.$inferSelect): RepoReviewRecord {
  return {
    id: row.id,
    githubId: row.githubId.toString(),
    nodeId: row.nodeId,
    owner: row.owner,
    name: row.name,
    fullName: row.fullName,
    description: row.description,
    summary: row.summary,
    primaryLanguage: row.primaryLanguage,
    topics: row.topics,
    licenseSpdx: row.licenseSpdx,
    stars: row.stars,
    forks: row.forks,
    openIssuesCount: row.openIssuesCount,
    pushedAt: row.pushedAt,
    githubCreatedAt: row.githubCreatedAt,
    defaultBranch: row.defaultBranch,
    isArchived: row.isArchived,
    isFork: row.isFork,
    status: row.status,
    reviewState: row.reviewState,
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    reviewReason: row.reviewReason,
    reviewDeferredUntil: row.reviewDeferredUntil,
    discoveryEvidence: row.discoveryEvidence,
    qualityGateStatus: row.qualityGateStatus,
    listedAt: row.listedAt,
    lastSyncedAt: row.lastSyncedAt,
    trendingScore: row.trendingScore,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Queue listing
// ---------------------------------------------------------------------------

const listReviewQueueSchema = z.object({
  reviewState: reviewStateSchema.default("pending"),
  status: repoStatusSchema.optional(),
  cursor: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(50),
  /**
   * Omit items attached to this discovery request. The admin pending queue
   * uses it for the latest search batch, which is rendered once in the Find
   * repos section instead of being duplicated below.
   */
  excludeDiscoveryRequestId: uuidSchema.optional(),
});
export type ListReviewQueueInput = z.input<typeof listReviewQueueSchema>;

const reviewQueueCursorSchema = z.object({
  p: z.string().refine((value) => value === "" || !Number.isNaN(Date.parse(value)), "invalid date"),
  f: z.string().min(1),
});

/**
 * Keyset page of repositories awaiting/after review, ordered by
 * (pushed_at DESC NULLS LAST, full_name ASC) using
 * repos_review_state_pushed_idx. Deferred rows stay in `pending` and display
 * `reviewDeferredUntil`.
 */
export async function listReviewQueue(
  db: Database,
  input: ListReviewQueueInput = {},
): Promise<Page<RepoReviewRecord>> {
  const filters = parseInput(listReviewQueueSchema, input);
  const conditions: SQL[] = [eq(repos.reviewState, filters.reviewState)];
  if (filters.status !== undefined) {
    conditions.push(eq(repos.status, filters.status));
  } else {
    // Removed rows can never be approved from the queue, so hide them by default.
    conditions.push(sql`${repos.status} <> 'removed'`);
  }
  if (filters.excludeDiscoveryRequestId !== undefined) {
    // Uses repo_discovery_request_items_pkey (request_id, repo_id).
    conditions.push(
      notExists(
        db
          .select({ repoId: repoDiscoveryRequestItems.repoId })
          .from(repoDiscoveryRequestItems)
          .where(
            and(
              eq(repoDiscoveryRequestItems.requestId, filters.excludeDiscoveryRequestId),
              eq(repoDiscoveryRequestItems.repoId, repos.id),
            ),
          ),
      ),
    );
  }
  if (filters.cursor !== undefined) {
    const cursor = decodeCursor(filters.cursor, reviewQueueCursorSchema);
    if (cursor.p === "") {
      conditions.push(and(isNull(repos.pushedAt), gt(repos.fullName, cursor.f)) ?? sql`false`);
    } else {
      const pushedAt = new Date(cursor.p);
      conditions.push(
        or(
          lt(repos.pushedAt, pushedAt),
          isNull(repos.pushedAt),
          and(eq(repos.pushedAt, pushedAt), gt(repos.fullName, cursor.f)),
        ) ?? sql`false`,
      );
    }
  }

  const rows = await db
    .select()
    .from(repos)
    .where(and(...conditions))
    .orderBy(sql`${repos.pushedAt} desc nulls last`, sql`${repos.fullName} asc`)
    .limit(filters.limit + 1);

  const hasMore = rows.length > filters.limit;
  const pageRows = hasMore ? rows.slice(0, filters.limit) : rows;
  const items = pageRows.map(toRepoReviewRecord);
  const last = items[items.length - 1];
  return {
    items,
    nextCursor:
      hasMore && last !== undefined
        ? encodeCursor({
            p: last.pushedAt === null ? "" : last.pushedAt.toISOString(),
            f: last.fullName,
          })
        : null,
  };
}

export interface ReviewQueueCounts {
  readonly pending: number;
  readonly approved: number;
  readonly dismissed: number;
}

/** Counts of reviewable repositories by review state (removed rows excluded) for admin summaries. */
export async function getReviewQueueCounts(db: Database): Promise<ReviewQueueCounts> {
  const [row] = await db
    .select({
      pending: sql<number>`(count(*) filter (where ${repos.reviewState} = 'pending' and ${repos.status} <> 'removed'))::int`,
      approved: sql<number>`(count(*) filter (where ${repos.reviewState} = 'approved' and ${repos.status} <> 'removed'))::int`,
      dismissed: sql<number>`(count(*) filter (where ${repos.reviewState} = 'dismissed' and ${repos.status} <> 'removed'))::int`,
    })
    .from(repos);
  const toCount = (value: unknown): number => {
    const count = Number(value);
    return Number.isFinite(count) && count >= 0 ? Math.trunc(count) : 0;
  };
  return {
    pending: toCount(row?.pending),
    approved: toCount(row?.approved),
    dismissed: toCount(row?.dismissed),
  };
}

/** Full review record for one repository, or null when it does not exist. */
export async function getRepoForReview(
  db: Database,
  input: { readonly repoId: string },
): Promise<RepoReviewRecord | null> {
  const parsed = parseInput(z.object({ repoId: uuidSchema }).strict(), input);
  const [row] = await db.select().from(repos).where(eq(repos.id, parsed.repoId)).limit(1);
  return row === undefined ? null : toRepoReviewRecord(row);
}

// ---------------------------------------------------------------------------
// Approve / dismiss / defer / override
// ---------------------------------------------------------------------------

const approveRepoInputSchema = z
  .object({
    repoId: uuidSchema,
    actorId: uuidSchema,
    reason: reasonSchema.optional(),
    now: validDateSchema,
  })
  .strict();
export type ApproveRepoInput = z.input<typeof approveRepoInputSchema>;

export type ApproveRepoResult =
  | {
      readonly kind: "approved";
      readonly repo: RepoReviewRecord;
      readonly outboxQueued: true;
    }
  | { readonly kind: "already"; readonly repo: RepoReviewRecord }
  | { readonly kind: "not_found" }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" }
  | { readonly kind: "dismissed_requires_override"; readonly repo: RepoReviewRecord }
  | { readonly kind: "removed"; readonly repo: RepoReviewRecord };

/**
 * Approve a pending repository and list it for publication. Also records the
 * approval/listing metadata, queues durable ingestion in the outbox and writes
 * an audit entry. Dismissed rows require an explicit override with a reason;
 * removed rows cannot be re-approved here. Re-approving an already approved and
 * listed repo is an idempotent no-op.
 *
 * @example
 * await approveRepo(db, { repoId, actorId: adminId, now: new Date() });
 */
export async function approveRepo(
  db: Database,
  input: ApproveRepoInput,
): Promise<ApproveRepoResult> {
  const parsed = parseInput(approveRepoInputSchema, input);
  return db.transaction(async (tx) => {
    const [repo] = await tx.select().from(repos).where(eq(repos.id, parsed.repoId)).for("update");
    if (repo === undefined) return { kind: "not_found" };

    const [actor] = await tx
      .select({ role: users.role, bannedAt: users.bannedAt })
      .from(users)
      .where(eq(users.id, parsed.actorId));
    if (actor === undefined) return { kind: "actor_not_found" };
    if (actor.bannedAt !== null || actor.role !== "admin") {
      return { kind: "actor_forbidden" };
    }

    if (repo.status === "removed") {
      return { kind: "removed", repo: toRepoReviewRecord(repo) };
    }
    if (repo.reviewState === "dismissed") {
      return { kind: "dismissed_requires_override", repo: toRepoReviewRecord(repo) };
    }
    if (repo.reviewState === "approved" && repo.status === "listed") {
      return { kind: "already", repo: toRepoReviewRecord(repo) };
    }

    const previousReviewState = repo.reviewState;
    const previousStatus = repo.status;
    const [updated] = await tx
      .update(repos)
      .set({
        reviewState: "approved",
        approvedBy: parsed.actorId,
        approvedAt: parsed.now,
        reviewedBy: parsed.actorId,
        reviewedAt: parsed.now,
        reviewReason: parsed.reason ?? null,
        reviewDeferredUntil: null,
        status: "listed",
        listedAt: repo.listedAt ?? parsed.now,
      })
      .where(eq(repos.id, repo.id))
      .returning();
    if (updated === undefined) throw new Error("Repo approval returned no row");

    await tx
      .insert(repoIngestionQueue)
      .values({
        repoId: updated.id,
        reason: "admin_approved",
        requestedBy: parsed.actorId,
        requestedAt: parsed.now,
        processedAt: null,
      })
      .onConflictDoUpdate({
        target: repoIngestionQueue.repoId,
        set: {
          reason: "admin_approved",
          requestedBy: parsed.actorId,
          requestedAt: parsed.now,
          processedAt: null,
        },
      });

    await tx.insert(auditLog).values({
      actorId: parsed.actorId,
      action: "repo.review_approved",
      target: updated.id,
      meta: {
        fullName: updated.fullName,
        previousReviewState,
        previousStatus,
        decision: "approved",
        reason: parsed.reason ?? null,
      },
    });

    return {
      kind: "approved",
      repo: toRepoReviewRecord(updated),
      outboxQueued: true,
    };
  });
}

const dismissRepoInputSchema = z
  .object({
    repoId: uuidSchema,
    actorId: uuidSchema,
    reason: reasonSchema,
    now: validDateSchema,
  })
  .strict();
export type DismissRepoInput = z.input<typeof dismissRepoInputSchema>;

export type DismissRepoResult =
  | { readonly kind: "dismissed"; readonly repo: RepoReviewRecord }
  | { readonly kind: "already"; readonly repo: RepoReviewRecord }
  | { readonly kind: "not_found" }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" };

/**
 * Dismiss a candidate with a mandatory reason. Clears approval metadata,
 * hides a listed repo, and deletes any unprocessed ingestion outbox row. A
 * dismissed row stays hidden from public queries and cannot be approved again
 * without overrideRepo. Repeated dismiss is an idempotent no-op.
 */
export async function dismissRepo(
  db: Database,
  input: DismissRepoInput,
): Promise<DismissRepoResult> {
  const parsed = parseInput(dismissRepoInputSchema, input);
  return db.transaction(async (tx) => {
    const [repo] = await tx.select().from(repos).where(eq(repos.id, parsed.repoId)).for("update");
    if (repo === undefined) return { kind: "not_found" };

    const [actor] = await tx
      .select({ role: users.role, bannedAt: users.bannedAt })
      .from(users)
      .where(eq(users.id, parsed.actorId));
    if (actor === undefined) return { kind: "actor_not_found" };
    if (actor.bannedAt !== null || actor.role !== "admin") {
      return { kind: "actor_forbidden" };
    }

    if (repo.reviewState === "dismissed") {
      return { kind: "already", repo: toRepoReviewRecord(repo) };
    }

    const previousReviewState = repo.reviewState;
    const previousStatus = repo.status;
    const [updated] = await tx
      .update(repos)
      .set({
        reviewState: "dismissed",
        approvedBy: null,
        approvedAt: null,
        reviewedBy: parsed.actorId,
        reviewedAt: parsed.now,
        reviewReason: parsed.reason,
        reviewDeferredUntil: null,
        status: repo.status === "listed" ? "hidden" : repo.status,
      })
      .where(eq(repos.id, repo.id))
      .returning();
    if (updated === undefined) throw new Error("Repo dismissal returned no row");

    await tx
      .delete(repoIngestionQueue)
      .where(and(eq(repoIngestionQueue.repoId, repo.id), isNull(repoIngestionQueue.processedAt)));

    await tx.insert(auditLog).values({
      actorId: parsed.actorId,
      action: "repo.review_dismissed",
      target: updated.id,
      meta: {
        fullName: updated.fullName,
        previousReviewState,
        previousStatus,
        decision: "dismissed",
        reason: parsed.reason,
      },
    });

    return { kind: "dismissed", repo: toRepoReviewRecord(updated) };
  });
}

const deferRepoInputSchema = z
  .object({
    repoId: uuidSchema,
    actorId: uuidSchema,
    reason: reasonSchema,
    deferUntil: validDateSchema,
    now: validDateSchema,
  })
  .strict()
  .refine((value) => value.deferUntil.getTime() > value.now.getTime(), {
    message: "deferUntil must be in the future",
    path: ["deferUntil"],
  });
export type DeferRepoInput = z.input<typeof deferRepoInputSchema>;

export type DeferRepoResult =
  | { readonly kind: "deferred"; readonly repo: RepoReviewRecord }
  | { readonly kind: "already"; readonly repo: RepoReviewRecord }
  | { readonly kind: "not_found" }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" }
  | { readonly kind: "conflict"; readonly reason: string; readonly repo: RepoReviewRecord };

/**
 * Defer a pending review item until a future timestamp, recording the reason.
 * The row remains `pending` (and hidden) and shows up in the queue with
 * `reviewDeferredUntil`. Only pending rows can be deferred; dismissed and
 * approved rows are conflicts. Repeating the same deferral is a no-op.
 */
export async function deferRepo(db: Database, input: DeferRepoInput): Promise<DeferRepoResult> {
  const parsed = parseInput(deferRepoInputSchema, input);
  return db.transaction(async (tx) => {
    const [repo] = await tx.select().from(repos).where(eq(repos.id, parsed.repoId)).for("update");
    if (repo === undefined) return { kind: "not_found" };

    const [actor] = await tx
      .select({ role: users.role, bannedAt: users.bannedAt })
      .from(users)
      .where(eq(users.id, parsed.actorId));
    if (actor === undefined) return { kind: "actor_not_found" };
    if (actor.bannedAt !== null || actor.role !== "admin") {
      return { kind: "actor_forbidden" };
    }

    if (repo.reviewState === "dismissed") {
      return {
        kind: "conflict",
        reason: "dismissed repositories cannot be deferred",
        repo: toRepoReviewRecord(repo),
      };
    }
    if (repo.reviewState === "approved") {
      return {
        kind: "conflict",
        reason: "approved repositories are not in the pending queue",
        repo: toRepoReviewRecord(repo),
      };
    }
    if (
      repo.reviewDeferredUntil !== null &&
      repo.reviewDeferredUntil.getTime() === parsed.deferUntil.getTime() &&
      repo.reviewReason === parsed.reason
    ) {
      return { kind: "already", repo: toRepoReviewRecord(repo) };
    }

    const previousDeferUntil = repo.reviewDeferredUntil;
    const [updated] = await tx
      .update(repos)
      .set({
        reviewedBy: parsed.actorId,
        reviewedAt: parsed.now,
        reviewReason: parsed.reason,
        reviewDeferredUntil: parsed.deferUntil,
      })
      .where(eq(repos.id, repo.id))
      .returning();
    if (updated === undefined) throw new Error("Repo deferral returned no row");

    await tx.insert(auditLog).values({
      actorId: parsed.actorId,
      action: "repo.review_deferred",
      target: updated.id,
      meta: {
        fullName: updated.fullName,
        previousReviewState: repo.reviewState,
        decision: "deferred",
        reason: parsed.reason,
        deferUntil: parsed.deferUntil.toISOString(),
        previousDeferUntil: previousDeferUntil?.toISOString() ?? null,
      },
    });

    return { kind: "deferred", repo: toRepoReviewRecord(updated) };
  });
}

const overrideRepoInputSchema = z
  .object({
    repoId: uuidSchema,
    actorId: uuidSchema,
    decision: z.enum(["approved", "dismissed"]),
    reason: reasonSchema,
    now: validDateSchema,
  })
  .strict();
export type OverrideRepoInput = z.input<typeof overrideRepoInputSchema>;

export type OverrideRepoResult =
  | {
      readonly kind: "overridden";
      readonly repo: RepoReviewRecord;
      readonly outboxQueued: boolean;
    }
  | { readonly kind: "already"; readonly repo: RepoReviewRecord }
  | { readonly kind: "not_found" }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" }
  | { readonly kind: "removed"; readonly repo: RepoReviewRecord };

/**
 * Force a review decision that normal transitions refuse (for example
 * re-approving a dismissed candidate), always requiring an explicit reason.
 * Writes a `repo.review_overridden` audit entry containing the reason.
 * Approve overrides queue durable ingestion; dismiss overrides hide the repo
 * and clear unprocessed outbox rows. Repeating the target state is a no-op.
 */
export async function overrideRepo(
  db: Database,
  input: OverrideRepoInput,
): Promise<OverrideRepoResult> {
  const parsed = parseInput(overrideRepoInputSchema, input);
  return db.transaction(async (tx) => {
    const [repo] = await tx.select().from(repos).where(eq(repos.id, parsed.repoId)).for("update");
    if (repo === undefined) return { kind: "not_found" };

    const [actor] = await tx
      .select({ role: users.role, bannedAt: users.bannedAt })
      .from(users)
      .where(eq(users.id, parsed.actorId));
    if (actor === undefined) return { kind: "actor_not_found" };
    if (actor.bannedAt !== null || actor.role !== "admin") {
      return { kind: "actor_forbidden" };
    }

    const previousReviewState = repo.reviewState;
    const previousStatus = repo.status;

    if (parsed.decision === "approved") {
      if (repo.status === "removed") {
        return { kind: "removed", repo: toRepoReviewRecord(repo) };
      }
      if (repo.reviewState === "approved" && repo.status === "listed") {
        return { kind: "already", repo: toRepoReviewRecord(repo) };
      }
      const [updated] = await tx
        .update(repos)
        .set({
          reviewState: "approved",
          approvedBy: parsed.actorId,
          approvedAt: parsed.now,
          reviewedBy: parsed.actorId,
          reviewedAt: parsed.now,
          reviewReason: parsed.reason,
          reviewDeferredUntil: null,
          status: "listed",
          listedAt: repo.listedAt ?? parsed.now,
        })
        .where(eq(repos.id, repo.id))
        .returning();
      if (updated === undefined) throw new Error("Repo override approval returned no row");

      await tx
        .insert(repoIngestionQueue)
        .values({
          repoId: updated.id,
          reason: "admin_override",
          requestedBy: parsed.actorId,
          requestedAt: parsed.now,
          processedAt: null,
        })
        .onConflictDoUpdate({
          target: repoIngestionQueue.repoId,
          set: {
            reason: "admin_override",
            requestedBy: parsed.actorId,
            requestedAt: parsed.now,
            processedAt: null,
          },
        });

      await tx.insert(auditLog).values({
        actorId: parsed.actorId,
        action: "repo.review_overridden",
        target: updated.id,
        meta: {
          fullName: updated.fullName,
          previousReviewState,
          previousStatus,
          decision: "approved",
          reason: parsed.reason,
        },
      });

      return {
        kind: "overridden",
        repo: toRepoReviewRecord(updated),
        outboxQueued: true,
      };
    }

    if (repo.reviewState === "dismissed") {
      return { kind: "already", repo: toRepoReviewRecord(repo) };
    }
    const [updated] = await tx
      .update(repos)
      .set({
        reviewState: "dismissed",
        approvedBy: null,
        approvedAt: null,
        reviewedBy: parsed.actorId,
        reviewedAt: parsed.now,
        reviewReason: parsed.reason,
        reviewDeferredUntil: null,
        status: repo.status === "listed" ? "hidden" : repo.status,
      })
      .where(eq(repos.id, repo.id))
      .returning();
    if (updated === undefined) throw new Error("Repo override dismissal returned no row");

    await tx
      .delete(repoIngestionQueue)
      .where(and(eq(repoIngestionQueue.repoId, repo.id), isNull(repoIngestionQueue.processedAt)));

    await tx.insert(auditLog).values({
      actorId: parsed.actorId,
      action: "repo.review_overridden",
      target: updated.id,
      meta: {
        fullName: updated.fullName,
        previousReviewState,
        previousStatus,
        decision: "dismissed",
        reason: parsed.reason,
      },
    });

    return {
      kind: "overridden",
      repo: toRepoReviewRecord(updated),
      outboxQueued: false,
    };
  });
}

// ---------------------------------------------------------------------------
// Audit trail
// ---------------------------------------------------------------------------

export interface RepoReviewAuditEntry {
  readonly id: string;
  readonly actorId: string | null;
  readonly action: string;
  readonly target: string | null;
  readonly meta: Record<string, unknown>;
  readonly createdAt: Date;
}

const listReviewAuditSchema = z.object({
  repoId: uuidSchema.optional(),
  cursor: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});
export type ListReviewAuditInput = z.input<typeof listReviewAuditSchema>;

const reviewAuditCursorSchema = z.object({
  c: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "invalid date"),
  i: uuidSchema,
});

/** Keyset page of repository review audit entries, newest first. */
export async function listRepoReviewAudit(
  db: Database,
  input: ListReviewAuditInput = {},
): Promise<Page<RepoReviewAuditEntry>> {
  const filters = parseInput(listReviewAuditSchema, input);
  const conditions: SQL[] = [like(auditLog.action, "repo.review_%")];
  if (filters.repoId !== undefined) {
    conditions.push(eq(auditLog.target, filters.repoId));
  }
  if (filters.cursor !== undefined) {
    const cursor = decodeCursor(filters.cursor, reviewAuditCursorSchema);
    const createdAt = new Date(cursor.c);
    if (Number.isNaN(createdAt.getTime())) throw new InvalidCursorError("Invalid cursor date");
    conditions.push(
      or(
        lt(auditLog.createdAt, createdAt),
        and(eq(auditLog.createdAt, createdAt), lt(auditLog.id, cursor.i)),
      ) ?? sql`false`,
    );
  }

  const rows = await db
    .select()
    .from(auditLog)
    .where(and(...conditions))
    .orderBy(sql`${auditLog.createdAt} desc`, sql`${auditLog.id} desc`)
    .limit(filters.limit + 1);

  const hasMore = rows.length > filters.limit;
  const pageRows = hasMore ? rows.slice(0, filters.limit) : rows;
  const items: RepoReviewAuditEntry[] = pageRows.map((row) => ({
    id: row.id,
    actorId: row.actorId,
    action: row.action,
    target: row.target,
    meta:
      typeof row.meta === "object" && row.meta !== null && !Array.isArray(row.meta)
        ? (row.meta as Record<string, unknown>)
        : {},
    createdAt: row.createdAt,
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
