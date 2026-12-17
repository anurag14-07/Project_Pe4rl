import type { JobContext } from "../context";
import type { EmptyPayload } from "../payloads";
import { insertDailySnapshots } from "../store";

export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** One snapshot row per listed repo for today (UTC); reruns on the same day insert nothing. */
export async function snapshotStarsHandler(ctx: JobContext, _payload: EmptyPayload): Promise<void> {
  const day = utcDay(ctx.now());
  const inserted = await insertDailySnapshots(ctx.pool, day);
  ctx.stats.day = day;
  ctx.stats.itemsProcessed = inserted;
}
