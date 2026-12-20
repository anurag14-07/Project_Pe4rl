import { evaluateDecorations } from "@osquest/core";
import {
  awardDecorations,
  ensureDecorationCatalog,
  getDecorationInputs,
  listDecorationUsers,
} from "@osquest/db";
import type { JobContext } from "../context";
import type { EvaluateDecorationsPayload } from "../payloads";

/** Users evaluated per keyset page during the nightly decoration sweep. */
export const DEFAULT_DECORATION_BATCH_SIZE = 200;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

async function evaluateOneUser(
  ctx: JobContext,
  userId: string,
  now: Date,
  counters: {
    decorationsAwarded: number;
    notificationsCreated: number;
    emailsQueued: number;
  },
): Promise<void> {
  const inputs = await getDecorationInputs(ctx.db, { userId });
  const evaluation = evaluateDecorations({
    totalPoints: inputs.totalPoints,
    merges: [...inputs.merges],
    nowMs: now.getTime(),
  });
  const result = await awardDecorations(ctx.db, {
    userId,
    keys: evaluation.awardedKeys,
    now,
    siteUrl: ctx.siteUrl,
  });
  if (result.kind === "user_not_found") {
    return;
  }
  counters.decorationsAwarded += result.newlyAwarded.length;
  counters.notificationsCreated += result.notificationsCreated;
  counters.emailsQueued += result.emailsQueued;
  if (result.unknownKeys.length > 0) {
    ctx.stats.errors.push({
      kind: "decoration_catalog_mismatch",
      message: `${userId}: unknown decoration key(s) ${result.unknownKeys.join(", ")}`,
    });
  }
}

/**
 * Evaluate deterministic decoration rules for a single user (enqueued after an
 * award) or for every non-banned user with ledger rows (nightly sweep). Rows
 * are inserted idempotently, so reruns never duplicate decorations,
 * notifications or emails. Per-user failures are recorded and the batch
 * continues; a shutdown signal stops between users/pages.
 */
export async function evaluateDecorationsHandler(
  ctx: JobContext,
  payload: EvaluateDecorationsPayload,
): Promise<void> {
  const now = ctx.now();
  const batchSize = payload.batchSize ?? DEFAULT_DECORATION_BATCH_SIZE;
  const counters = {
    decorationsAwarded: 0,
    notificationsCreated: 0,
    emailsQueued: 0,
  };
  ctx.stats.decorationsAwarded = 0;
  ctx.stats.notificationsCreated = 0;
  ctx.stats.emailsQueued = 0;

  await ensureDecorationCatalog(ctx.db);

  if (payload.userId !== undefined) {
    if (ctx.signal.aborted) {
      ctx.stats.aborted = true;
      return;
    }
    try {
      await evaluateOneUser(ctx, payload.userId, now, counters);
    } catch (error) {
      ctx.stats.errors.push({
        kind: errorKind(error),
        message: `${payload.userId}: ${errorMessage(error)}`,
      });
    }
    ctx.stats.itemsProcessed = 1;
    ctx.stats.decorationsAwarded = counters.decorationsAwarded;
    ctx.stats.notificationsCreated = counters.notificationsCreated;
    ctx.stats.emailsQueued = counters.emailsQueued;
    return;
  }

  let afterUserId: string | undefined;
  let itemsProcessed = 0;
  do {
    if (ctx.signal.aborted) {
      ctx.stats.aborted = true;
      break;
    }
    const page = await listDecorationUsers(ctx.db, {
      limit: batchSize,
      ...(afterUserId === undefined ? {} : { afterUserId }),
    });
    for (const userId of page.userIds) {
      if (ctx.signal.aborted) {
        ctx.stats.aborted = true;
        break;
      }
      try {
        await evaluateOneUser(ctx, userId, now, counters);
      } catch (error) {
        ctx.stats.errors.push({
          kind: errorKind(error),
          message: `${userId}: ${errorMessage(error)}`,
        });
      }
      itemsProcessed += 1;
    }
    afterUserId = page.nextAfterUserId ?? undefined;
  } while (afterUserId !== undefined && ctx.stats.aborted !== true);

  ctx.stats.itemsProcessed = itemsProcessed;
  ctx.stats.decorationsAwarded = counters.decorationsAwarded;
  ctx.stats.notificationsCreated = counters.notificationsCreated;
  ctx.stats.emailsQueued = counters.emailsQueued;
}
