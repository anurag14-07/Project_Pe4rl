import { loadWebEnv } from "@osquest/config";
import { QueryInputError, startClaim } from "@osquest/db";
import { getClaimActor } from "@/lib/claim-auth";
import {
  claimErrorRedirect,
  claimJsonResponse,
  isAllowedGitHubIssueUrl,
  loginRedirectForIssue,
  mapStartClaimResult,
  noStoreRedirect,
  parseIssueIdParam,
  rateLimitedPageResponse,
} from "@/lib/claims";
import { getDb } from "@/lib/db";
import { logRouteFailure } from "@/lib/logger";
import { checkClaimRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

/**
 * Browser claim entry (GET /api/claims/start?issue=<uuid>).
 *
 * Signed-out visitors are sent to the `/login` interstitial with a validated
 * same-origin callbackUrl that returns them to this exact URL after GitHub
 * OAuth, preserving intent. Authenticated non-banned users start the claim;
 * only after the claim transaction commits are they redirected (303) to the
 * stored GitHub issue URL. Failures redirect to `/dashboard?claim_error=<code>`.
 */
export const dynamic = "force-dynamic";

function internalFailure(error?: unknown): Response {
  logRouteFailure("/api/claims/start", error, "internal_error");
  return noStoreRedirect(claimErrorRedirect("invalid_request"), 303);
}

export async function GET(request: Request): Promise<Response> {
  try {
    const issueId = parseIssueIdParam(new URL(request.url).searchParams.get("issue"));
    if (issueId === null) {
      return claimJsonResponse(
        { ok: false, error: "invalid_request", message: "A valid issue id is required." },
        400,
      );
    }

    const env = loadWebEnv();
    const ip = clientIpFromHeaders(request.headers);
    const db = getDb();
    const access = await getClaimActor();

    if (access.kind !== "authenticated") {
      const ipOnly = await checkClaimRateLimit(db, { action: "start", userId: null, ip });
      if (!ipOnly.allowed) return rateLimitedPageResponse(ipOnly.retryAfterSeconds);
      if (access.kind === "banned") {
        return noStoreRedirect(claimErrorRedirect("banned"), 303);
      }
      return noStoreRedirect(loginRedirectForIssue(issueId), 303);
    }

    const decision = await checkClaimRateLimit(db, {
      action: "start",
      userId: access.actor.id,
      ip,
    });
    if (!decision.allowed) return rateLimitedPageResponse(decision.retryAfterSeconds);

    const result = await startClaim(db, {
      userId: access.actor.id,
      issueId,
      aiRatingEnabled: env.AI_RATING_ENABLED,
      now: new Date(),
    });
    const outcome = mapStartClaimResult(result);
    if (!outcome.body.ok) {
      return noStoreRedirect(claimErrorRedirect(outcome.body.error), 303);
    }
    if (!isAllowedGitHubIssueUrl(outcome.body.issueUrl)) {
      logRouteFailure("/api/claims/start", undefined, "rejected_non_github_url");
      return noStoreRedirect(claimErrorRedirect("invalid_request"), 303);
    }
    return noStoreRedirect(outcome.body.issueUrl, 303);
  } catch (error) {
    if (error instanceof QueryInputError) {
      return noStoreRedirect(claimErrorRedirect("invalid_request"), 303);
    }
    return internalFailure(error);
  }
}
