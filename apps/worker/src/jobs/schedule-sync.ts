import type { JobContext } from "../context";
import type { ScheduleSyncPayload } from "../payloads";
import { QUOTA_GUARD_FRACTION, SCHEDULE_SYNC_DEFAULT_BATCH } from "../schedule";
import { dueIntervalMinutes, isHotRepo, listDueRepos } from "../store";

/**
 * Picks due repos and enqueues sync-repo with a per-repo singleton key.
 * Quota guard: while the first core token's remaining quota is below 20% of
 * its limit, enqueue nothing; scheduling resumes automatically after reset
 * (the pool snapshot resets once the reset window passes).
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
  const repos = await listDueRepos(
    ctx.pool,
    now,
    payload.batchLimit ?? SCHEDULE_SYNC_DEFAULT_BATCH,
  );
  ctx.stats.due = repos.length;
  let enqueued = 0;
  for (const repo of repos) {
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
  ctx.stats.itemsProcessed = repos.length;
}
