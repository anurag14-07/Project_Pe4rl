import { getSiteActivity, QueryInputError } from "@osquest/db";
import { getAdminActor } from "@/lib/admin-auth";
import { parseAnalyticsRange } from "@/lib/analytics";
import { getDb } from "@/lib/db";
import { rateLimitedResponse } from "@/lib/http-boundary";
import { logRouteFailure } from "@/lib/logger";
import { checkAnalyticsReadRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

/**
 * Admin-only Site activity feed for the live dashboard. Reads first-party
 * aggregate data from Postgres and never calls GitHub.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function respond(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

export async function GET(request: Request): Promise<Response> {
  try {
    const access = await getAdminActor();
    if (access.kind === "unauthenticated") {
      return respond({ ok: false, error: "unauthenticated" }, 401);
    }
    if (access.kind === "forbidden") {
      return respond({ ok: false, error: "forbidden" }, 403);
    }

    const db = getDb();
    const limit = await checkAnalyticsReadRateLimit(db, {
      userId: access.actor.id,
      ip: clientIpFromHeaders(request.headers),
    });
    if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);

    const range = parseAnalyticsRange(new URL(request.url).searchParams.get("range"));
    const activity = await getSiteActivity(db, { range });
    return respond({ ok: true, activity });
  } catch (error) {
    if (error instanceof QueryInputError) {
      return respond({ ok: false, error: "invalid_request" }, 400);
    }
    logRouteFailure("/api/admin/activity", error);
    return respond({ ok: false, error: "internal_error" }, 500);
  }
}
