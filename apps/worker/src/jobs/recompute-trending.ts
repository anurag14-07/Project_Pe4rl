import { trendingScore } from "@osquest/core";
import type { JobContext } from "../context";
import type { EmptyPayload } from "../payloads";
import { listTrendingInputs, updateTrendingScore } from "../store";
import { utcDay } from "./snapshot-stars";

/** stars/forks gained in 7d come from snapshots (missing days degrade to 0). */
export async function recomputeTrendingHandler(
  ctx: JobContext,
  _payload: EmptyPayload,
): Promise<void> {
  const now = ctx.now();
  const rows = await listTrendingInputs(ctx.pool, utcDay(now));
  for (const row of rows) {
    if (ctx.signal.aborted) break;
    const ageDays = Math.max(0, (now.getTime() - row.githubCreatedAt.getTime()) / (24 * 3600_000));
    const result = trendingScore({
      starsGained7d: row.starsGained7d,
      forksGained7d: row.forksGained7d,
      goodFirstIssueCount: row.goodFirstIssueCount,
      ageDays,
    });
    await updateTrendingScore(ctx.pool, row.repoId, result.score);
    ctx.stats.itemsProcessed += 1;
  }
  await ctx.revalidate(["home"], "recompute-trending");
}
