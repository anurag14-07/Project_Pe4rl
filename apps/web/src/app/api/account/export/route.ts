import { exportAccount, QueryInputError } from "@osquest/db";
import { getClaimActor } from "@/lib/claim-auth";
import { getDb } from "@/lib/db";
import { jsonErrorResponse, rateLimitedResponse } from "@/lib/http-boundary";
import { checkAccountRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

/**
 * Owner data export (`GET /api/account/export`).
 *
 * Returns every stored row about the signed-in user except credentials
 * (sessions and OAuth tokens are never selected or returned) as a JSON
 * attachment. Cache-Control is no-store and the response is rate-limited per
 * IP and user via Postgres.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    const access = await getClaimActor();
    if (access.kind === "unauthenticated") {
      return jsonErrorResponse(401, "unauthenticated");
    }
    if (access.kind === "banned") {
      return jsonErrorResponse(403, "banned");
    }

    const db = getDb();
    const limit = await checkAccountRateLimit(db, {
      action: "export",
      userId: access.actor.id,
      ip: clientIpFromHeaders(request.headers),
    });
    if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);

    const result = await exportAccount(db, {
      userId: access.actor.id,
      now: new Date(),
    });
    if (result.kind === "not_found") {
      return jsonErrorResponse(404, "account_not_found");
    }
    if (result.kind === "deleted") {
      return jsonErrorResponse(410, "account_deleted");
    }

    return new Response(JSON.stringify(result.data), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": 'attachment; filename="osquest-export.json"',
        "cache-control": "no-store",
        pragma: "no-cache",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof QueryInputError) {
      return jsonErrorResponse(400, "invalid_request");
    }
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[api/account/export] ${name}`);
    return jsonErrorResponse(500, "internal_error");
  }
}
