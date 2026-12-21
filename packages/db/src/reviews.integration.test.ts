import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import {
  approveRepo,
  deferRepo,
  dismissRepo,
  getRepoForReview,
  InvalidCursorError,
  listRepoReviewAudit,
  listReviewQueue,
  overrideRepo,
  QueryInputError,
} from "./queries";
import {
  auditLog,
  repoDiscoveryRequestItems,
  repoDiscoveryRequests,
  repoIngestionQueue,
} from "./schema";
import { openTestDatabase, resetTestData } from "./test-support/database";
import { createRepo, createUser } from "./test-support/fixtures";

let handle: DatabaseHandle;

beforeAll(() => {
  handle = openTestDatabase();
});

beforeEach(async () => {
  await resetTestData(handle);
});

afterAll(async () => {
  await handle.close();
});

const NOW = new Date("2026-12-19T12:00:00.000Z");
const FUTURE = new Date("2026-12-21T12:00:00.000Z");
const PAST = new Date("2026-12-18T12:00:00.000Z");

async function createAdmin(): Promise<{ id: string }> {
  return createUser(handle, { role: "admin", login: `admin-${crypto.randomUUID().slice(0, 8)}` });
}

async function createPendingRepo(overrides: Parameters<typeof createRepo>[1] = {}) {
  return createRepo(handle, {
    status: "hidden",
    listedAt: null,
    reviewState: "pending",
    approvedAt: null,
    approvedBy: null,
    ...overrides,
  });
}

async function auditRowsFor(repoId: string) {
  return handle.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.target, repoId)))
    .orderBy(auditLog.createdAt, auditLog.id);
}

async function outboxRowsFor(repoId: string) {
  return handle.db.select().from(repoIngestionQueue).where(eq(repoIngestionQueue.repoId, repoId));
}

describe("listReviewQueue and getRepoForReview", () => {
  it("pages pending candidates by pushed_at desc nulls last then full_name asc", async () => {
    const nullB = await createPendingRepo({ fullName: "org/null-b", pushedAt: null });
    const nullA = await createPendingRepo({ fullName: "org/null-a", pushedAt: null });
    const newer = await createPendingRepo({
      fullName: "org/newer",
      pushedAt: new Date("2026-12-10T00:00:00.000Z"),
    });
    const olderA = await createPendingRepo({
      fullName: "org/older-a",
      pushedAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    const olderB = await createPendingRepo({
      fullName: "org/older-b",
      pushedAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    // Non-pending rows and other statuses are excluded.
    await createRepo(handle, { status: "listed", reviewState: "approved" });
    await createPendingRepo({
      fullName: "org/removed",
      status: "removed",
    });

    const expected = [newer.id, olderA.id, olderB.id, nullA.id, nullB.id];
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listReviewQueue(handle.db, {
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      seen.push(...page.items.map((item) => item.id));
      expect(page.items.length).toBeLessThanOrEqual(1);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual(expected);

    const listedOnly = await listReviewQueue(handle.db, { status: "listed" });
    expect(listedOnly.items).toEqual([]);

    await expect(listReviewQueue(handle.db, { cursor: "not-a-cursor" })).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
    await expect(listReviewQueue(handle.db, { limit: 0 })).rejects.toBeInstanceOf(QueryInputError);
  });

  it("excludes repos from the requested discovery batch only when asked", async () => {
    const admin = await createAdmin();
    const inBatch = await createPendingRepo({ fullName: "org/in-batch" });
    const other = await createPendingRepo({ fullName: "org/other" });

    const [request] = await handle.db
      .insert(repoDiscoveryRequests)
      .values({ requestedBy: admin.id, resultLimit: 50 })
      .returning();
    const requestId = request?.id;
    if (requestId === undefined) throw new Error("discovery request fixture missing");
    await handle.db.insert(repoDiscoveryRequestItems).values({
      requestId,
      repoId: inBatch.id,
      position: 1,
    });

    const all = await listReviewQueue(handle.db, { reviewState: "pending", limit: 50 });
    expect(all.items.map((item) => item.id).sort()).toEqual([inBatch.id, other.id].sort());

    const excluded = await listReviewQueue(handle.db, {
      reviewState: "pending",
      limit: 50,
      excludeDiscoveryRequestId: requestId,
    });
    expect(excluded.items.map((item) => item.id)).toEqual([other.id]);
    expect(excluded.nextCursor).toBeNull();

    // A different request id does not exclude anything from this batch.
    const unrelated = await listReviewQueue(handle.db, {
      reviewState: "pending",
      limit: 50,
      excludeDiscoveryRequestId: "00000000-0000-4000-8000-000000000000",
    });
    expect(unrelated.items.map((item) => item.id).sort()).toEqual([inBatch.id, other.id].sort());

    // Invalid UUIDs are rejected at the query boundary.
    await expect(
      listReviewQueue(handle.db, { excludeDiscoveryRequestId: "not-a-uuid" }),
    ).rejects.toBeInstanceOf(QueryInputError);
  });

  it("returns one review record and exposes deferred state after a deferral", async () => {
    const admin = await createAdmin();
    const repo = await createPendingRepo({ fullName: "org/deferred" });
    await deferRepo(handle.db, {
      repoId: repo.id,
      actorId: admin.id,
      reason: "Waiting for maintainer response",
      deferUntil: FUTURE,
      now: NOW,
    });

    const record = await getRepoForReview(handle.db, { repoId: repo.id });
    expect(record).toMatchObject({
      id: repo.id,
      reviewState: "pending",
      reviewDeferredUntil: FUTURE,
      reviewReason: "Waiting for maintainer response",
      reviewedBy: admin.id,
      reviewedAt: NOW,
    });
    const queued = await listReviewQueue(handle.db);
    expect(queued.items.map((item) => item.id)).toEqual([repo.id]);
    expect(queued.items[0]?.reviewDeferredUntil).toEqual(FUTURE);

    expect(
      await getRepoForReview(handle.db, { repoId: "00000000-0000-4000-8000-000000000000" }),
    ).toBeNull();
  });
});

describe("approveRepo", () => {
  it("approves a pending candidate, lists it, queues outbox ingestion and audits once", async () => {
    const admin = await createAdmin();
    const repo = await createPendingRepo({ fullName: "org/approve-me" });

    const result = await approveRepo(handle.db, {
      repoId: repo.id,
      actorId: admin.id,
      reason: "Useful good-first-issue backlog",
      now: NOW,
    });
    if (result.kind !== "approved") throw new Error(`Unexpected kind: ${result.kind}`);
    expect(result.outboxQueued).toBe(true);
    expect(result.repo).toMatchObject({
      status: "listed",
      reviewState: "approved",
      approvedBy: admin.id,
      approvedAt: NOW,
      reviewedBy: admin.id,
      reviewedAt: NOW,
      reviewReason: "Useful good-first-issue backlog",
      reviewDeferredUntil: null,
    });
    expect(result.repo.listedAt).toEqual(NOW);

    const outbox = await outboxRowsFor(repo.id);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      repoId: repo.id,
      reason: "admin_approved",
      requestedBy: admin.id,
      requestedAt: NOW,
      processedAt: null,
    });

    const audits = await auditRowsFor(repo.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: admin.id,
      action: "repo.review_approved",
      target: repo.id,
      meta: {
        fullName: "org/approve-me",
        previousReviewState: "pending",
        previousStatus: "hidden",
        decision: "approved",
        reason: "Useful good-first-issue backlog",
      },
    });

    const repeat = await approveRepo(handle.db, {
      repoId: repo.id,
      actorId: admin.id,
      now: new Date("2026-12-19T13:00:00.000Z"),
    });
    expect(repeat.kind).toBe("already");
    expect(await auditRowsFor(repo.id)).toHaveLength(1);
    expect(await outboxRowsFor(repo.id)).toHaveLength(1);
  });

  it("rejects dismissed and removed rows and non-admin or missing actors", async () => {
    const admin = await createAdmin();
    const plainUser = await createUser(handle);
    const bannedAdmin = await createUser(handle, {
      role: "admin",
      bannedAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    const dismissed = await createPendingRepo({
      reviewState: "dismissed",
      reviewReason: "Previously rejected",
    });
    const removed = await createRepo(handle, { status: "removed", listedAt: null });
    const pending = await createPendingRepo();

    const dismissedResult = await approveRepo(handle.db, {
      repoId: dismissed.id,
      actorId: admin.id,
      now: NOW,
    });
    expect(dismissedResult.kind).toBe("dismissed_requires_override");

    const removedResult = await approveRepo(handle.db, {
      repoId: removed.id,
      actorId: admin.id,
      now: NOW,
    });
    expect(removedResult.kind).toBe("removed");

    expect(
      (await approveRepo(handle.db, { repoId: pending.id, actorId: plainUser.id, now: NOW })).kind,
    ).toBe("actor_forbidden");
    expect(
      (await approveRepo(handle.db, { repoId: pending.id, actorId: bannedAdmin.id, now: NOW }))
        .kind,
    ).toBe("actor_forbidden");
    expect(
      (
        await approveRepo(handle.db, {
          repoId: pending.id,
          actorId: "00000000-0000-4000-8000-000000000000",
          now: NOW,
        })
      ).kind,
    ).toBe("actor_not_found");
    expect(
      (
        await approveRepo(handle.db, {
          repoId: "00000000-0000-4000-8000-000000000000",
          actorId: admin.id,
          now: NOW,
        })
      ).kind,
    ).toBe("not_found");

    const unchanged = await getRepoForReview(handle.db, { repoId: pending.id });
    expect(unchanged?.reviewState).toBe("pending");
    expect(unchanged?.status).toBe("hidden");
    expect(await auditRowsFor(pending.id)).toHaveLength(0);
    expect(await outboxRowsFor(pending.id)).toHaveLength(0);
  });
});

describe("dismissRepo", () => {
  it("hides listed repos, clears approval metadata, removes pending outbox and audits", async () => {
    const admin = await createAdmin();
    const repo = await createRepo(handle, {
      status: "listed",
      reviewState: "approved",
      approvedAt: PAST,
      approvedBy: admin.id,
    });
    // Seed an unprocessed outbox row that dismissal must remove.
    await handle.db.insert(repoIngestionQueue).values({
      repoId: repo.id,
      reason: "admin_approved",
      requestedBy: admin.id,
    });
    // A processed row is historical and stays.
    const processedRepo = await createPendingRepo({ fullName: "org/processed-queue" });
    await handle.db.insert(repoIngestionQueue).values({
      repoId: processedRepo.id,
      reason: "admin_approved",
      requestedBy: admin.id,
      processedAt: PAST,
    });

    const result = await dismissRepo(handle.db, {
      repoId: repo.id,
      actorId: admin.id,
      reason: "Maintainer asked to be removed",
      now: NOW,
    });
    if (result.kind !== "dismissed") throw new Error(`Unexpected kind: ${result.kind}`);
    expect(result.repo).toMatchObject({
      status: "hidden",
      reviewState: "dismissed",
      approvedBy: null,
      approvedAt: null,
      reviewedBy: admin.id,
      reviewedAt: NOW,
      reviewReason: "Maintainer asked to be removed",
    });
    expect(await outboxRowsFor(repo.id)).toEqual([]);

    const audits = await auditRowsFor(repo.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "repo.review_dismissed",
      meta: {
        decision: "dismissed",
        previousReviewState: "approved",
        previousStatus: "listed",
        reason: "Maintainer asked to be removed",
      },
    });

    const repeat = await dismissRepo(handle.db, {
      repoId: repo.id,
      actorId: admin.id,
      reason: "Again",
      now: new Date("2026-12-20T00:00:00.000Z"),
    });
    expect(repeat.kind).toBe("already");
    expect(await auditRowsFor(repo.id)).toHaveLength(1);

    // Processed outbox rows survive dismissal.
    await dismissRepo(handle.db, {
      repoId: processedRepo.id,
      actorId: admin.id,
      reason: "Duplicate of another repo",
      now: NOW,
    });
    expect(await outboxRowsFor(processedRepo.id)).toHaveLength(1);
  });

  it("validates the mandatory reason, actor authorization and missing rows", async () => {
    const admin = await createAdmin();
    const plainUser = await createUser(handle);
    const repo = await createPendingRepo();

    await expect(
      dismissRepo(handle.db, { repoId: repo.id, actorId: admin.id, reason: "  ", now: NOW }),
    ).rejects.toBeInstanceOf(QueryInputError);
    expect(
      (
        await dismissRepo(handle.db, {
          repoId: repo.id,
          actorId: plainUser.id,
          reason: "no",
          now: NOW,
        })
      ).kind,
    ).toBe("actor_forbidden");
    expect(
      (
        await dismissRepo(handle.db, {
          repoId: "00000000-0000-4000-8000-000000000000",
          actorId: admin.id,
          reason: "missing",
          now: NOW,
        })
      ).kind,
    ).toBe("not_found");
    expect(await auditRowsFor(repo.id)).toHaveLength(0);
  });
});

describe("deferRepo", () => {
  it("keeps the candidate pending and hidden with a future deferral and reason", async () => {
    const admin = await createAdmin();
    const repo = await createPendingRepo();

    const result = await deferRepo(handle.db, {
      repoId: repo.id,
      actorId: admin.id,
      reason: "Needs a second reviewer next week",
      deferUntil: FUTURE,
      now: NOW,
    });
    if (result.kind !== "deferred") throw new Error(`Unexpected kind: ${result.kind}`);
    expect(result.repo).toMatchObject({
      status: "hidden",
      reviewState: "pending",
      reviewDeferredUntil: FUTURE,
      reviewReason: "Needs a second reviewer next week",
      reviewedBy: admin.id,
      reviewedAt: NOW,
    });
    expect(await outboxRowsFor(repo.id)).toEqual([]);
    const audits = await auditRowsFor(repo.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "repo.review_deferred",
      meta: {
        decision: "deferred",
        reason: "Needs a second reviewer next week",
        deferUntil: FUTURE.toISOString(),
        previousDeferUntil: null,
      },
    });

    const repeat = await deferRepo(handle.db, {
      repoId: repo.id,
      actorId: admin.id,
      reason: "Needs a second reviewer next week",
      deferUntil: FUTURE,
      now: new Date("2026-12-20T00:00:00.000Z"),
    });
    expect(repeat.kind).toBe("already");
    expect(await auditRowsFor(repo.id)).toHaveLength(1);
  });

  it("rejects past deferrals, blank reasons and non-pending states", async () => {
    const admin = await createAdmin();
    const pending = await createPendingRepo();
    const approved = await createRepo(handle, { status: "listed", reviewState: "approved" });
    const dismissed = await createPendingRepo({
      reviewState: "dismissed",
      reviewReason: "No",
    });

    await expect(
      deferRepo(handle.db, {
        repoId: pending.id,
        actorId: admin.id,
        reason: "Past date",
        deferUntil: PAST,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(QueryInputError);
    await expect(
      deferRepo(handle.db, {
        repoId: pending.id,
        actorId: admin.id,
        reason: "  ",
        deferUntil: FUTURE,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(QueryInputError);
    expect(
      (
        await deferRepo(handle.db, {
          repoId: approved.id,
          actorId: admin.id,
          reason: "Not pending",
          deferUntil: FUTURE,
          now: NOW,
        })
      ).kind,
    ).toBe("conflict");
    expect(
      (
        await deferRepo(handle.db, {
          repoId: dismissed.id,
          actorId: admin.id,
          reason: "Dismissed",
          deferUntil: FUTURE,
          now: NOW,
        })
      ).kind,
    ).toBe("conflict");
    expect(await auditRowsFor(pending.id)).toHaveLength(0);
  });
});

describe("overrideRepo", () => {
  it("approves a dismissed candidate with an explicit reason, outbox and override audit", async () => {
    const admin = await createAdmin();
    const repo = await createPendingRepo({
      reviewState: "dismissed",
      reviewReason: "Auto-dismissed earlier",
    });

    const result = await overrideRepo(handle.db, {
      repoId: repo.id,
      actorId: admin.id,
      decision: "approved",
      reason: "Owner reconsidered after upstream cleanup",
      now: NOW,
    });
    if (result.kind !== "overridden") throw new Error(`Unexpected kind: ${result.kind}`);
    expect(result.outboxQueued).toBe(true);
    expect(result.repo).toMatchObject({
      status: "listed",
      reviewState: "approved",
      approvedBy: admin.id,
      approvedAt: NOW,
      reviewedBy: admin.id,
      reviewedAt: NOW,
      reviewReason: "Owner reconsidered after upstream cleanup",
    });

    const outbox = await outboxRowsFor(repo.id);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      reason: "admin_override",
      requestedBy: admin.id,
      requestedAt: NOW,
      processedAt: null,
    });
    const audits = await auditRowsFor(repo.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "repo.review_overridden",
      meta: {
        previousReviewState: "dismissed",
        previousStatus: "hidden",
        decision: "approved",
        reason: "Owner reconsidered after upstream cleanup",
      },
    });

    const repeat = await overrideRepo(handle.db, {
      repoId: repo.id,
      actorId: admin.id,
      decision: "approved",
      reason: "Again",
      now: new Date("2026-12-20T00:00:00.000Z"),
    });
    expect(repeat.kind).toBe("already");
    expect(await auditRowsFor(repo.id)).toHaveLength(1);
    expect(await outboxRowsFor(repo.id)).toHaveLength(1);
  });

  it("can override to dismissed, hides listed rows, clears outbox and refuses removed approval", async () => {
    const admin = await createAdmin();
    const listed = await createRepo(handle, {
      status: "listed",
      reviewState: "approved",
      approvedAt: PAST,
      approvedBy: admin.id,
    });
    await handle.db.insert(repoIngestionQueue).values({
      repoId: listed.id,
      reason: "admin_approved",
    });
    const removed = await createRepo(handle, { status: "removed", listedAt: null });

    const result = await overrideRepo(handle.db, {
      repoId: listed.id,
      actorId: admin.id,
      decision: "dismissed",
      reason: "License changed unexpectedly",
      now: NOW,
    });
    if (result.kind !== "overridden") throw new Error(`Unexpected kind: ${result.kind}`);
    expect(result.outboxQueued).toBe(false);
    expect(result.repo).toMatchObject({
      status: "hidden",
      reviewState: "dismissed",
      approvedBy: null,
      approvedAt: null,
      reviewReason: "License changed unexpectedly",
      reviewedBy: admin.id,
      reviewedAt: NOW,
    });
    expect(await outboxRowsFor(listed.id)).toEqual([]);
    expect((await auditRowsFor(listed.id)).map((row) => row.action)).toEqual([
      "repo.review_overridden",
    ]);

    expect(
      (
        await overrideRepo(handle.db, {
          repoId: listed.id,
          actorId: admin.id,
          decision: "dismissed",
          reason: "Repeat",
          now: new Date("2026-12-20T00:00:00.000Z"),
        })
      ).kind,
    ).toBe("already");

    const removedResult = await overrideRepo(handle.db, {
      repoId: removed.id,
      actorId: admin.id,
      decision: "approved",
      reason: "Should still refuse removed",
      now: NOW,
    });
    expect(removedResult.kind).toBe("removed");

    await expect(
      overrideRepo(handle.db, {
        repoId: listed.id,
        actorId: admin.id,
        decision: "approved",
        reason: "",
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(QueryInputError);

    const plainUser = await createUser(handle);
    expect(
      (
        await overrideRepo(handle.db, {
          repoId: listed.id,
          actorId: plainUser.id,
          decision: "approved",
          reason: "Not an admin",
          now: NOW,
        })
      ).kind,
    ).toBe("actor_forbidden");
  });
});

describe("listRepoReviewAudit", () => {
  it("filters review actions by repo and paginates ties by id desc", async () => {
    const admin = await createAdmin();
    const repoA = await createPendingRepo({ fullName: "org/audit-a" });
    const repoB = await createPendingRepo({ fullName: "org/audit-b" });
    const sameTime = new Date("2026-12-19T10:00:00.000Z");

    const inserted = await handle.db
      .insert(auditLog)
      .values([
        {
          actorId: admin.id,
          action: "repo.review_approved",
          target: repoA.id,
          meta: { decision: "approved", reason: "first" },
          createdAt: sameTime,
        },
        {
          actorId: admin.id,
          action: "repo.review_overridden",
          target: repoA.id,
          meta: { decision: "dismissed", reason: "second" },
          createdAt: sameTime,
        },
        {
          actorId: admin.id,
          action: "repo.review_deferred",
          target: repoA.id,
          meta: { decision: "deferred", reason: "third" },
          createdAt: sameTime,
        },
        {
          actorId: admin.id,
          action: "repo.review_dismissed",
          target: repoB.id,
          meta: { decision: "dismissed", reason: "other repo" },
          createdAt: new Date("2026-12-19T11:00:00.000Z"),
        },
        {
          actorId: admin.id,
          action: "repo.synced",
          target: repoA.id,
          meta: {},
          createdAt: new Date("2026-12-19T12:00:00.000Z"),
        },
      ])
      .returning();

    const expected = inserted
      .filter((row) => row.target === repoA.id && row.action.startsWith("repo.review_"))
      .map((row) => row.id)
      .sort()
      .reverse();

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listRepoReviewAudit(handle.db, {
        repoId: repoA.id,
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual(expected);

    const all = await listRepoReviewAudit(handle.db, { limit: 10 });
    expect(all.items).toHaveLength(4);
    expect(all.items[0]?.target).toBe(repoB.id);
    expect(all.items.map((item) => item.action)).not.toContain("repo.synced");

    await expect(listRepoReviewAudit(handle.db, { cursor: "not-a-cursor" })).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
  });
});
