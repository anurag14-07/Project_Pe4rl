import { expireStaleClaims } from "@osquest/db";
import type { JobContext } from "../context";
import type { EmptyPayload } from "../payloads";

/**
 * Hourly expiry: active claims older than CLAIM_EXPIRY_DAYS without a linked
 * PR move to `expired` with the `stale_no_linked_pr` reason. One conditional
 * UPDATE; rerunning is a no-op.
 */
export async function expireClaimsHandler(ctx: JobContext, _payload: EmptyPayload): Promise<void> {
  const result = await expireStaleClaims(ctx.db, { now: ctx.now() });
  ctx.stats.itemsProcessed = result.expiredCount;
  ctx.stats.expiredCount = result.expiredCount;
  ctx.stats.claimIds = result.claimIds;
}
