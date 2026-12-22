import { loadWebEnv } from "@osquest/config";
import { QueryInputError, recordPageView } from "@osquest/db";
import {
  createVisitorHash,
  parseAnalyticsCollectBody,
  shouldTrackAnalyticsPath,
} from "@/lib/analytics";
import { getDb } from "@/lib/db";
import {
  rateLimitedResponse,
  readBoundedJsonBody,
  validateSameOriginJsonMutation,
} from "@/lib/http-boundary";
import { logRouteFailure } from "@/lib/logger";
import { checkAnalyticsCollectRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

/**
 * First-party, cookie-free page-view beacon. Stores only a normalized path
 * and a keyed visitor HMAC; no IP, user agent, or cross-site identifier is
 * persisted. Respects Do Not Track and ignores admin/API paths.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;
const MAX_BODY_BYTES = 2048;

function noContent(): Response {
  return new Response(null, { status: 204, headers: NO_STORE });
}

function respondError(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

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
      return respondError({ ok: false, error: requestCheck.error }, requestCheck.status);
    }

    if (request.headers.get("dnt") === "1") return noContent();

    const body = await readBoundedJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) {
      return respondError({ ok: false, error: body.error }, body.status);
    }
    const parsed = parseAnalyticsCollectBody(body.value);
    if (!parsed.ok) {
      return respondError({ ok: false, error: "invalid_body" }, 400);
    }
    if (!shouldTrackAnalyticsPath(parsed.path)) return noContent();

    const db = getDb();
    const ip = clientIpFromHeaders(request.headers);
    const limit = await checkAnalyticsCollectRateLimit(db, { ip });
    if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);

    const visitorHash = createVisitorHash({
      ip,
      userAgent: request.headers.get("user-agent") ?? "",
      secret: env.AUTH_SECRET,
    });
    await recordPageView(db, { path: parsed.path, visitorHash });
    return noContent();
  } catch (error) {
    if (error instanceof QueryInputError) {
      return respondError({ ok: false, error: "invalid_request" }, 400);
    }
    logRouteFailure("/api/analytics/collect", error);
    return respondError({ ok: false, error: "internal_error" }, 500);
  }
}
