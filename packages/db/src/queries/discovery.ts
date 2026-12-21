import { scrubPiiText } from "@osquest/core";
import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { repoDiscoveryRequestItems, repoDiscoveryRequests, repos, users } from "../schema";
import { parseInput, UUID_REGEX } from "./cursor";
import { type RepoReviewRecord, toRepoReviewRecord } from "./reviews";

/**
 * Admin-triggered repository discovery request queue.
 *
 * The web app only creates/reuses a durable `queued` request row and reads the
 * latest request; it never calls GitHub. The worker claims the oldest queued
 * row (`FOR UPDATE SKIP LOCKED`), searches GitHub with the existing discovery
 * queries and quality gates, and records only passing, brand-new repositories
 * as `pending` + `hidden` item rows. A partial unique index allows at most one
 * active (`queued`/`running`) request, so repeated admin clicks reuse the
 * in-flight request instead of piling up work.
 */

const uuidSchema = z.string().regex(UUID_REGEX, "must be a UUID");
const validDateSchema = z
  .date()
  .refine((value) => !Number.isNaN(value.getTime()), "must be a valid Date");

export const DISCOVERY_RESULT_LIMIT_DEFAULT = 50;
export const DISCOVERY_RESULT_LIMIT_MAX = 50;
export const DISCOVERY_REQUEST_STALE_ERROR = "Discovery request timed out before completion.";
/** Postgres NOTIFY channel fired when a queued discovery request is inserted. */
export const DISCOVERY_QUEUED_CHANNEL = "repo_discovery_request_queued";

const MAX_ERROR_MESSAGE_LENGTH = 1000;

export type DiscoveryRequestStatus = "queued" | "running" | "completed" | "failed";

export interface DiscoveryRequestRecord {
  readonly id: string;
  readonly requestedBy: string;
  readonly status: DiscoveryRequestStatus;
  readonly requestedAt: Date;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
  readonly resultLimit: number;
  readonly stats: Record<string, unknown>;
  readonly errorMessage: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface DiscoveryRequestItem {
  readonly position: number;
  readonly createdAt: Date;
  readonly repo: RepoReviewRecord;
}

export interface DiscoveryRequestDetail {
  readonly request: DiscoveryRequestRecord;
  readonly items: readonly DiscoveryRequestItem[];
}

function toRequestRecord(row: typeof repoDiscoveryRequests.$inferSelect): DiscoveryRequestRecord {
  return {
    id: row.id,
    requestedBy: row.requestedBy,
    status: row.status,
    requestedAt: row.requestedAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    resultLimit: row.resultLimit,
    stats: row.stats,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const statsSchema = z.record(z.string(), z.unknown());

// ---------------------------------------------------------------------------
// Create / get (web)
// ---------------------------------------------------------------------------

const createOrGetSchema = z
  .object({
    actorId: uuidSchema,
    now: validDateSchema,
    resultLimit: z
      .number()
      .int()
      .min(1)
      .max(DISCOVERY_RESULT_LIMIT_MAX)
      .default(DISCOVERY_RESULT_LIMIT_DEFAULT),
  })
  .strict();
export type CreateOrGetDiscoveryRequestInput = z.input<typeof createOrGetSchema>;

export type CreateDiscoveryRequestResult =
  | { readonly kind: "created"; readonly request: DiscoveryRequestRecord }
  | { readonly kind: "existing"; readonly request: DiscoveryRequestRecord }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" };

/**
 * Queue a discovery request for a fresh, stored, non-banned admin. If an
 * active request exists (or wins a concurrent insert race), that request is
 * returned as `existing` instead of creating a second one.
 */
export async function createOrGetDiscoveryRequest(
  db: Database,
  input: CreateOrGetDiscoveryRequestInput,
): Promise<CreateDiscoveryRequestResult> {
  const parsed = parseInput(createOrGetSchema, input);
  return db.transaction(async (tx) => {
    const [actor] = await tx
      .select({ role: users.role, bannedAt: users.bannedAt })
      .from(users)
      .where(eq(users.id, parsed.actorId))
      .for("update");
    if (actor === undefined) return { kind: "actor_not_found" as const };
    if (actor.bannedAt !== null || actor.role !== "admin") {
      return { kind: "actor_forbidden" as const };
    }

    const active = await tx
      .select()
      .from(repoDiscoveryRequests)
      .where(inArray(repoDiscoveryRequests.status, ["queued", "running"]))
      .orderBy(desc(repoDiscoveryRequests.createdAt), desc(repoDiscoveryRequests.id))
      .limit(1);
    if (active[0] !== undefined) {
      return { kind: "existing" as const, request: toRequestRecord(active[0]) };
    }

    const [inserted] = await tx
      .insert(repoDiscoveryRequests)
      .values({
        requestedBy: parsed.actorId,
        status: "queued",
        requestedAt: parsed.now,
        resultLimit: parsed.resultLimit,
        stats: {},
        createdAt: parsed.now,
        updatedAt: parsed.now,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted !== undefined) {
      return { kind: "created" as const, request: toRequestRecord(inserted) };
    }

    // A concurrent request became active between the SELECT and INSERT. Read
    // the committed active row (fresh snapshot per statement under READ COMMITTED).
    const [raced] = await tx
      .select()
      .from(repoDiscoveryRequests)
      .where(inArray(repoDiscoveryRequests.status, ["queued", "running"]))
      .orderBy(desc(repoDiscoveryRequests.createdAt), desc(repoDiscoveryRequests.id))
      .limit(1);
    if (raced !== undefined) {
      return { kind: "existing" as const, request: toRequestRecord(raced) };
    }
    throw new Error("Discovery request insert conflicted without a visible active request");
  });
}

/**
 * Latest discovery request (by created_at DESC, id DESC) and its result items
 * in display order. Returns null before the first request.
 */
export async function getLatestDiscoveryRequest(
  db: Database,
): Promise<DiscoveryRequestDetail | null> {
  return db.transaction(async (tx) => {
    const [request] = await tx
      .select()
      .from(repoDiscoveryRequests)
      .orderBy(desc(repoDiscoveryRequests.createdAt), desc(repoDiscoveryRequests.id))
      .limit(1);
    if (request === undefined) return null;

    const rows = await tx
      .select({
        position: repoDiscoveryRequestItems.position,
        itemCreatedAt: repoDiscoveryRequestItems.createdAt,
        repo: repos,
      })
      .from(repoDiscoveryRequestItems)
      .innerJoin(repos, eq(repoDiscoveryRequestItems.repoId, repos.id))
      .where(eq(repoDiscoveryRequestItems.requestId, request.id))
      .orderBy(asc(repoDiscoveryRequestItems.position));

    return {
      request: toRequestRecord(request),
      items: rows.map((row) => ({
        position: row.position,
        createdAt: row.itemCreatedAt,
        repo: toRepoReviewRecord(row.repo),
      })),
    };
  });
}

// ---------------------------------------------------------------------------
// Worker claim / completion / failure
// ---------------------------------------------------------------------------

const claimSchema = z.object({ now: validDateSchema }).strict();
export type ClaimDiscoveryRequestInput = z.input<typeof claimSchema>;

export type ClaimDiscoveryRequestResult =
  | { readonly kind: "claimed"; readonly request: DiscoveryRequestRecord }
  | { readonly kind: "none" };

/**
 * Claim the oldest queued request under `FOR UPDATE SKIP LOCKED` and mark it
 * `running`. Concurrent workers never claim the same row.
 */
export async function claimDiscoveryRequest(
  db: Database,
  input: ClaimDiscoveryRequestInput,
): Promise<ClaimDiscoveryRequestResult> {
  const parsed = parseInput(claimSchema, input);
  return db.transaction(async (tx) => {
    const [next] = await tx
      .select()
      .from(repoDiscoveryRequests)
      .where(eq(repoDiscoveryRequests.status, "queued"))
      .orderBy(asc(repoDiscoveryRequests.requestedAt), asc(repoDiscoveryRequests.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (next === undefined) return { kind: "none" as const };

    const [updated] = await tx
      .update(repoDiscoveryRequests)
      .set({
        status: "running",
        startedAt: parsed.now,
        finishedAt: null,
        errorMessage: null,
      })
      .where(eq(repoDiscoveryRequests.id, next.id))
      .returning();
    if (updated === undefined) throw new Error("Discovery request claim returned no row");
    return { kind: "claimed" as const, request: toRequestRecord(updated) };
  });
}

const githubIdSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/, "must be a decimal GitHub id")
  .refine((value) => {
    if (!/^[1-9][0-9]{0,18}$/.test(value)) return false;
    return BigInt(value) <= 9_223_372_036_854_775_807n;
  }, "must fit in a signed 64-bit integer");

const candidateSchema = z
  .object({
    githubId: githubIdSchema,
    nodeId: z.string().trim().min(1).max(256),
    owner: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(100),
    fullName: z.string().trim().min(1).max(201),
    description: z.string().nullable(),
    primaryLanguage: z.string().nullable(),
    topics: z.array(z.string().max(100)).max(50),
    licenseSpdx: z.string().nullable(),
    stars: z.number().int().min(0),
    forks: z.number().int().min(0),
    openIssuesCount: z.number().int().min(0),
    pushedAt: validDateSchema.nullable(),
    githubCreatedAt: validDateSchema.nullable(),
    defaultBranch: z.string().trim().min(1).max(256),
    isArchived: z.boolean(),
    isFork: z.boolean(),
    discoveryEvidence: z.record(z.string(), z.unknown()),
    qualityGateStatus: z.enum(["pass", "fail", "unknown"]),
  })
  .strict();
export type DiscoveryCandidateInput = z.input<typeof candidateSchema>;

const completeSchema = z
  .object({
    requestId: uuidSchema,
    candidates: z.array(candidateSchema).max(DISCOVERY_RESULT_LIMIT_MAX),
    stats: statsSchema,
    now: validDateSchema,
  })
  .strict();
export type CompleteDiscoveryRequestInput = z.input<typeof completeSchema>;

export type CompleteDiscoveryRequestResult =
  | {
      readonly kind: "completed";
      readonly request: DiscoveryRequestRecord;
      readonly stored: number;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "skipped"; readonly reason: "not_running" };

/**
 * Finish a running request atomically. Each candidate is inserted as a
 * brand-new `pending` + `hidden` repo (`ON CONFLICT DO NOTHING` on every
 * unique identity, so existing, approved, dismissed or removed rows are never
 * touched) and gets one immutable item row at the next position, capped by the
 * request's `result_limit`. The number actually stored is written to both the
 * returned result and `stats.stored`.
 */
export async function completeDiscoveryRequest(
  db: Database,
  input: CompleteDiscoveryRequestInput,
): Promise<CompleteDiscoveryRequestResult> {
  const parsed = parseInput(completeSchema, input);
  return db.transaction(async (tx) => {
    const [request] = await tx
      .select()
      .from(repoDiscoveryRequests)
      .where(eq(repoDiscoveryRequests.id, parsed.requestId))
      .for("update");
    if (request === undefined) return { kind: "not_found" as const };
    if (request.status !== "running") {
      return { kind: "skipped" as const, reason: "not_running" as const };
    }

    let stored = 0;
    for (const candidate of parsed.candidates) {
      if (stored >= request.resultLimit) break;
      const [inserted] = await tx
        .insert(repos)
        .values({
          githubId: BigInt(candidate.githubId),
          nodeId: candidate.nodeId,
          owner: candidate.owner,
          name: candidate.name,
          fullName: candidate.fullName,
          description: candidate.description,
          primaryLanguage: candidate.primaryLanguage,
          topics: [...candidate.topics],
          licenseSpdx: candidate.licenseSpdx,
          stars: candidate.stars,
          forks: candidate.forks,
          openIssuesCount: candidate.openIssuesCount,
          pushedAt: candidate.pushedAt,
          githubCreatedAt: candidate.githubCreatedAt,
          defaultBranch: candidate.defaultBranch,
          isArchived: candidate.isArchived,
          isFork: candidate.isFork,
          status: "hidden",
          reviewState: "pending",
          discoveryEvidence: candidate.discoveryEvidence,
          qualityGateStatus: candidate.qualityGateStatus,
        })
        .onConflictDoNothing()
        .returning({ id: repos.id });
      if (inserted === undefined) continue;

      await tx.insert(repoDiscoveryRequestItems).values({
        requestId: request.id,
        repoId: inserted.id,
        position: stored + 1,
        createdAt: parsed.now,
      });
      stored += 1;
    }

    const finalStats = { ...parsed.stats, stored };
    const [updated] = await tx
      .update(repoDiscoveryRequests)
      .set({
        status: "completed",
        finishedAt: parsed.now,
        errorMessage: null,
        stats: finalStats,
      })
      .where(eq(repoDiscoveryRequests.id, request.id))
      .returning();
    if (updated === undefined) throw new Error("Discovery request completion returned no row");
    return { kind: "completed" as const, request: toRequestRecord(updated), stored };
  });
}

const failSchema = z
  .object({
    requestId: uuidSchema,
    errorMessage: z.string().trim().min(1).max(4000),
    stats: statsSchema.optional(),
    now: validDateSchema,
  })
  .strict();
export type FailDiscoveryRequestInput = z.input<typeof failSchema>;

export type FailDiscoveryRequestResult =
  | { readonly kind: "failed"; readonly request: DiscoveryRequestRecord }
  | { readonly kind: "not_found" }
  | { readonly kind: "skipped"; readonly reason: "not_running" };

/**
 * Mark a claimed request failed with a scrubbed, bounded error message.
 * Only `running` rows transition; completed/failed/queued requests are skipped.
 */
export async function failDiscoveryRequest(
  db: Database,
  input: FailDiscoveryRequestInput,
): Promise<FailDiscoveryRequestResult> {
  const parsed = parseInput(failSchema, input);
  const safeMessage = scrubPiiText(parsed.errorMessage, MAX_ERROR_MESSAGE_LENGTH).trim();
  const errorMessage = safeMessage.length > 0 ? safeMessage : "Discovery request failed.";
  return db.transaction(async (tx) => {
    const [request] = await tx
      .select()
      .from(repoDiscoveryRequests)
      .where(eq(repoDiscoveryRequests.id, parsed.requestId))
      .for("update");
    if (request === undefined) return { kind: "not_found" as const };
    if (request.status !== "running") {
      return { kind: "skipped" as const, reason: "not_running" as const };
    }
    const [updated] = await tx
      .update(repoDiscoveryRequests)
      .set({
        status: "failed",
        finishedAt: parsed.now,
        errorMessage,
        ...(parsed.stats !== undefined ? { stats: parsed.stats } : {}),
      })
      .where(eq(repoDiscoveryRequests.id, request.id))
      .returning();
    if (updated === undefined) throw new Error("Discovery request failure returned no row");
    return { kind: "failed" as const, request: toRequestRecord(updated) };
  });
}

const requeueSchema = z.object({ requestId: uuidSchema, now: validDateSchema }).strict();
export type RequeueDiscoveryRequestInput = z.input<typeof requeueSchema>;

export type RequeueDiscoveryRequestResult =
  | { readonly kind: "requeued"; readonly request: DiscoveryRequestRecord }
  | { readonly kind: "not_found" }
  | { readonly kind: "skipped"; readonly reason: "not_running" };

/**
 * Return a running request to the queue (used when GitHub rate limits interrupt
 * the worker) so the replacement deferred job can claim it again.
 */
export async function requeueDiscoveryRequest(
  db: Database,
  input: RequeueDiscoveryRequestInput,
): Promise<RequeueDiscoveryRequestResult> {
  const parsed = parseInput(requeueSchema, input);
  return db.transaction(async (tx) => {
    const [request] = await tx
      .select()
      .from(repoDiscoveryRequests)
      .where(eq(repoDiscoveryRequests.id, parsed.requestId))
      .for("update");
    if (request === undefined) return { kind: "not_found" as const };
    if (request.status !== "running") {
      return { kind: "skipped" as const, reason: "not_running" as const };
    }
    const [updated] = await tx
      .update(repoDiscoveryRequests)
      .set({
        status: "queued",
        startedAt: null,
        finishedAt: null,
        errorMessage: null,
      })
      .where(eq(repoDiscoveryRequests.id, request.id))
      .returning();
    if (updated === undefined) throw new Error("Discovery request requeue returned no row");
    return { kind: "requeued" as const, request: toRequestRecord(updated) };
  });
}

const expireStaleSchema = z.object({ now: validDateSchema, staleBefore: validDateSchema }).strict();
export type ExpireStaleDiscoveryRequestsInput = z.input<typeof expireStaleSchema>;

export type ExpireStaleDiscoveryRequestsResult = {
  readonly expired: number;
  readonly requestIds: readonly string[];
};

/**
 * Fail running requests whose `started_at` is older than `staleBefore`
 * (worker crashed or shut down mid-search). Reruns are no-ops.
 */
export async function expireStaleDiscoveryRequests(
  db: Database,
  input: ExpireStaleDiscoveryRequestsInput,
): Promise<ExpireStaleDiscoveryRequestsResult> {
  const parsed = parseInput(expireStaleSchema, input);
  const updated = await db
    .update(repoDiscoveryRequests)
    .set({
      status: "failed",
      finishedAt: parsed.now,
      errorMessage: DISCOVERY_REQUEST_STALE_ERROR,
    })
    .where(
      and(
        eq(repoDiscoveryRequests.status, "running"),
        lt(repoDiscoveryRequests.startedAt, parsed.staleBefore),
      ),
    )
    .returning({ id: repoDiscoveryRequests.id });
  return { expired: updated.length, requestIds: updated.map((row) => row.id) };
}
