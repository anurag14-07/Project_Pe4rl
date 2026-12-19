import { loadWebEnv } from "@osquest/config";
import { QueryInputError, startClaim } from "@osquest/db";
import { getClaimActor } from "@/lib/claim-auth";
import {
  CLAIM_BODY_MAX_BYTES,
  claimErrorMessage,
  claimJsonResponse,
  mapStartClaimResult,
  parseClaimIssueBody,
  rateLimitedJsonResponse,
} from "@/lib/claims";
import { getDb } from "@/lib/db";
import { readBoundedJsonBody, validateSameOriginJsonMutation } from "@/lib/http-boundary";
import {
  CLAIM_RATE_LIMITS,
  checkClaimRateLimit,
  clientIpFromHeaders,
  getClaimRateLimiter,
} from "@/lib/rate-limit";

/**
 * Claim start endpoint (same-origin JSON POST only).
 *
 * Order: Origin/CSRF check -> fresh database-backed identity -> per-IP and
 * per-user rate limits -> bounded zod body -> single-transaction `startClaim`
 * (locks user, re-checks ban/open/listed/gate/limit/frozen rating+points) ->
 * JSON with the stored GitHub issue URL. Idempotent for an active claim.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    const env = loadWebEnv();
    const requestCheck = validateSameOriginJsonMutation({
      method: request.method,
      requestUrl: request.url,
      siteUrl: env.SITE_URL,
      origin: request.headers.get("origin"),
      host: request.headers.get("host"),
      secFetchSite: request.headers.get("sec-fetch-site"),
      contentType: request.headers.get("content-type"),
    });
    if (!requestCheck.ok) {
      return claimJsonResponse({ ok: false, error: requestCheck.error }, requestCheck.status);
    }

    const ip = clientIpFromHeaders(request.headers);
    const limiter = getClaimRateLimiter();
    const access = await getClaimActor();

    if (access.kind !== "authenticated") {
      const ipOnly = limiter.check(`ip:start:${ip}`, CLAIM_RATE_LIMITS.startPerIp);
      if (!ipOnly.allowed) return rateLimitedJsonResponse(ipOnly.retryAfterSeconds);
      if (access.kind === "banned") {
        return claimJsonResponse(
          { ok: false, error: "banned", message: claimErrorMessage("banned") },
          403,
        );
      }
      return claimJsonResponse(
        { ok: false, error: "unauthenticated", message: claimErrorMessage("unauthenticated") },
        401,
      );
    }

    const decision = checkClaimRateLimit({
      limiter,
      action: "start",
      userId: access.actor.id,
      ip,
    });
    if (!decision.allowed) return rateLimitedJsonResponse(decision.retryAfterSeconds);

    const body = await readBoundedJsonBody(request, CLAIM_BODY_MAX_BYTES);
    if (!body.ok) {
      return claimJsonResponse({ ok: false, error: body.error }, body.status);
    }
    const parsed = parseClaimIssueBody(body.value);
    if (!parsed.ok) {
      return claimJsonResponse({ ok: false, error: "invalid_body", fields: parsed.fields }, 400);
    }

    const result = await startClaim(getDb(), {
      userId: access.actor.id,
      issueId: parsed.issueId,
      aiRatingEnabled: env.AI_RATING_ENABLED,
      now: new Date(),
    });
    const outcome = mapStartClaimResult(result);
    return claimJsonResponse(outcome.body, outcome.status);
  } catch (error) {
    if (error instanceof QueryInputError) {
      return claimJsonResponse({ ok: false, error: "invalid_request" }, 400);
    }
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[api/claims] ${name}`);
    return claimJsonResponse({ ok: false, error: "internal_error" }, 500);
  }
}
