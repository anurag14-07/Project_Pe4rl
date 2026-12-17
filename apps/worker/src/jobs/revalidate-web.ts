import type { JobContext } from "../context";
import type { RevalidateWebPayload } from "../payloads";

const REVALIDATE_TIMEOUT_MS = 5000;

/**
 * POST {SITE_URL}/api/revalidate, Authorization: Bearer REVALIDATE_SECRET,
 * JSON {tags}. Runs as its own job so failures never fail a sync. In dev,
 * failures only log at debug level.
 */
export async function postRevalidate(
  fetchFn: typeof fetch,
  siteUrl: string,
  secret: string,
  tags: readonly string[],
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REVALIDATE_TIMEOUT_MS);
  try {
    const response = await fetchFn(`${siteUrl.replace(/\/+$/, "")}/api/revalidate`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ tags: [...tags] }),
      signal: controller.signal,
    });
    return response.ok;
  } finally {
    clearTimeout(timer);
  }
}

export async function revalidateWebHandler(
  ctx: JobContext,
  payload: RevalidateWebPayload,
): Promise<void> {
  ctx.stats.tags = [...payload.tags];
  let ok = false;
  try {
    ok = await postRevalidate(ctx.fetchFn, ctx.siteUrl, ctx.revalidateSecret, payload.tags);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.stats.errors.push({ kind: "revalidate_failed", message });
    ctx.stats.itemsProcessed = payload.tags.length;
    if (ctx.isDev) {
      ctx.logger.debug({ err: message, tags: payload.tags }, "revalidate failed (dev)");
    } else {
      ctx.logger.warn({ err: message, tags: payload.tags }, "revalidate failed");
    }
    throw error;
  }
  ctx.stats.itemsProcessed = payload.tags.length;
  if (!ok) {
    ctx.stats.errors.push({
      kind: "revalidate_http_error",
      message: "Non-2xx from /api/revalidate",
    });
    if (ctx.isDev) {
      ctx.logger.debug({ tags: payload.tags }, "revalidate returned non-2xx (dev)");
    } else {
      ctx.logger.warn({ tags: payload.tags }, "revalidate returned non-2xx");
    }
    throw new Error("Revalidate endpoint returned non-2xx");
  }
  ctx.stats.revalidated = true;
}
