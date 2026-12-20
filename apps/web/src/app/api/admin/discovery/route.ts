import { loadWebEnv } from "@osquest/config";
import { QueryInputError } from "@osquest/db";
import { getAdminActor } from "@/lib/admin-auth";
import {
  executeAdminDiscoveryRequest,
  loadAdminDiscovery,
  parseAdminDiscoveryAction,
  readDiscoveryJsonBody,
  validateAdminDiscoveryMutation,
} from "@/lib/admin-discovery";
import { getDb } from "@/lib/db";
import { rateLimitedResponse } from "@/lib/http-boundary";
import { logRouteFailure } from "@/lib/logger";
import { checkAdminMutationRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

/**
 * Admin repository discovery endpoint (strict stored-admin + allow-list only).
 *
 * `GET` returns the latest discovery request and its candidate rows. `POST`
 * (same-origin JSON only, admin mutation rate limit, bounded empty object body)
 * queues a durable worker request or reuses the active one. Web never calls
 * GitHub; only the worker searches and persists candidates.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function respond(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

async function handleAdminDiscoveryStatus(): Promise<Response> {
  const access = await getAdminActor();
  if (access.kind === "unauthenticated") {
    return respond(
      { ok: false, error: "unauthenticated", message: "Sign in with GitHub to continue." },
      401,
    );
  }
  if (access.kind === "forbidden") {
    return respond(
      {
        ok: false,
        error: "forbidden",
        message: "Only administrators can view repository searches.",
      },
      403,
    );
  }

  const outcome = await loadAdminDiscovery(getDb());
  return respond(outcome.body, outcome.status);
}

export async function GET(): Promise<Response> {
  try {
    return await handleAdminDiscoveryStatus();
  } catch (error) {
    if (error instanceof QueryInputError) {
      return respond({ ok: false, error: "invalid_request" }, 400);
    }
    logRouteFailure("/api/admin/discovery", error);
    return respond({ ok: false, error: "internal_error" }, 500);
  }
}

async function handleAdminDiscoveryRequest(request: Request): Promise<Response> {
  const env = loadWebEnv();
  const requestCheck = validateAdminDiscoveryMutation({
    method: request.method,
    requestUrl: request.url,
    siteUrl: env.SITE_URL,
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
    contentType: request.headers.get("content-type"),
  });
  if (!requestCheck.ok) {
    return respond({ ok: false, error: requestCheck.error }, requestCheck.status);
  }

  const access = await getAdminActor();
  if (access.kind === "unauthenticated") {
    return respond(
      { ok: false, error: "unauthenticated", message: "Sign in with GitHub to continue." },
      401,
    );
  }
  if (access.kind === "forbidden") {
    return respond(
      {
        ok: false,
        error: "forbidden",
        message: "Only administrators can find repositories.",
      },
      403,
    );
  }

  const db = getDb();
  const limit = await checkAdminMutationRateLimit(db, {
    userId: access.actor.id,
    ip: clientIpFromHeaders(request.headers),
  });
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);

  const body = await readDiscoveryJsonBody(request);
  if (!body.ok) {
    return respond({ ok: false, error: body.error }, body.status);
  }

  const parsed = parseAdminDiscoveryAction(body.value);
  if (!parsed.ok) {
    return respond({ ok: false, error: "invalid_body", fields: parsed.fields }, 400);
  }

  const outcome = await executeAdminDiscoveryRequest({
    db,
    actorId: access.actor.id,
    now: new Date(),
  });
  return respond(outcome.body, outcome.status);
}

export async function POST(request: Request): Promise<Response> {
  try {
    return await handleAdminDiscoveryRequest(request);
  } catch (error) {
    if (error instanceof QueryInputError) {
      return respond({ ok: false, error: "invalid_request" }, 400);
    }
    logRouteFailure("/api/admin/discovery", error);
    return respond({ ok: false, error: "internal_error" }, 500);
  }
}
