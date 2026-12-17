import { refreshLeaderboards } from "@osquest/db";
import type { JobContext } from "../context";
import type { EmptyPayload } from "../payloads";

/** REFRESH MATERIALIZED VIEW CONCURRENTLY for both leaderboard views. */
export async function refreshLeaderboardsHandler(
  ctx: JobContext,
  _payload: EmptyPayload,
): Promise<void> {
  await refreshLeaderboards(ctx.db);
  ctx.stats.itemsProcessed = 2;
}
