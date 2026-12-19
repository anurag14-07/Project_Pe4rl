import type { JobContext } from "../context";
import type { ScheduleSyncPayload } from "../payloads";
import { QUOTA_GUARD_FRACTION, SCHEDULE_SYNC_DEFAULT_BATCH } from "../schedule";
import {
  dueIntervalMinutes,
  isHotRepo,
  listDueRepos,
  listPendingRepoIngestion,
  markRepoIngestionProcessed,
} from "../store";

/**
 * Drains the durable ingestion outbox first, then picks due approved+listed
 * repos and enqueues sync-repo with a per-repo singleton key. Outbox rows for
 * rows that are not approved+listed are marked processed without enqueuing,
 * so a later admin dismissal never leaves a permanent pending row.
 * Quota guard: while the first core token's remaining quota is below 20% of
 * its limit, enqueue nothing (and leave outbox rows pending); scheduling
 * resumes automatically after reset.
 */
export async function scheduleSyncHandler(
  ctx: JobContext,
  payload: ScheduleSyncPayload,
): Promise<void> {
  const quota = ctx.github.coreQuota();
  if (
    quota !== null &&
    quota.limit !== null &&
    quota.limit > 0 &&
    quota.remaining !== null &&
    quota.remaining < QUOTA_GUARD_FRACTION * quota.limit
  ) {
    ctx.stats.quotaGuard = true;
    ctx.stats.quotaRemaining = quota.remaining;
    ctx.stats.quotaLimit = quota.limit;
    ctx.logger.info(
      { remaining: quota.remaining, limit: quota.limit },
      "quota guard: skipping enqueue",
    );
    return;
  }

  const now = ctx.now();
  const outboxHandled = new Set<string>();
  let outboxProcessed = 0;
  let outboxEnqueued = 0;
  const pending = await listPendingRepoIngestion(ctx.pool);
  for (const item of pending) {
    if (ctx.signal.aborted) break;
    if (item.reviewState === "approved" && item.status === "listed") {
      const priority = item.lastSyncedAt === null ? 10 : isHotRepo(item, now) ? 5 : 1;
      const id = await ctx.enqueue(
        "sync-repo",
        { repoId: item.repoId },
        {
          singletonKey: `sync-repo:${item.repoId}`,
          singletonSeconds: Math.round(dueIntervalMinutes(item, now) * 60),
          priority,
        },
      );
      if (id !== null) outboxEnqueued += 1;
      outboxHandled.add(item.repoId);
    }
    await markRepoIngestionProcessed(ctx.pool, item.repoId, now);
    outboxProcessed += 1;
  }
  ctx.stats.outboxProcessed = outboxProcessed;
  ctx.stats.outboxEnqueued = outboxEnqueued;

  const due = (
    await listDueRepos(ctx.pool, now, payload.batchLimit ?? SCHEDULE_SYNC_DEFAULT_BATCH)
  ).filter((repo) => !outboxHandled.has(repo.id));
  ctx.stats.due = due.length;
  let enqueued = 0;
  for (const repo of due) {
    if (ctx.signal.aborted) break;
    const priority = repo.lastSyncedAt === null ? 10 : isHotRepo(repo, now) ? 5 : 1;
    const id = await ctx.enqueue(
      "sync-repo",
      { repoId: repo.id },
      {
        singletonKey: `sync-repo:${repo.id}`,
        singletonSeconds: Math.round(dueIntervalMinutes(repo, now) * 60),
        priority,
      },
    );
    if (id !== null) enqueued += 1;
  }
  ctx.stats.enqueued = enqueued;
  ctx.stats.itemsProcessed = due.length;
}
