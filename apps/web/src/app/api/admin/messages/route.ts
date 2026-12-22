import { loadWebEnv } from "@osquest/config";
import { QueryInputError } from "@osquest/db";
import { getAdminActor } from "@/lib/admin-auth";
import {
  executeAdminMessageAction,
  parseAdminMessageAction,
  readAdminMessageJsonBody,
  validateAdminMessageMutation,
} from "@/lib/admin-messages";
import { getDb } from "@/lib/db";
import { rateLimitedResponse } from "@/lib/http-boundary";
import { logRouteFailure } from "@/lib/logger";
import { checkAdminMutationRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

/**
 * Admin in-app message endpoint (strict stored-admin only, same-origin JSON
 * POST). Broadcasts to every active member or DMs one GitHub login. Delivery
 * is a Postgres transaction creating `admin_message` notifications and performs
 * no GitHub calls.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function respond(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

async function handleAdminMessage(request: Request): Promise<Response> {
  const env = loadWebEnv();
  const requestCheck = validateAdminMessageMutation({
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
        message: "Only administrators can send messages.",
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

  const body = await readAdminMessageJsonBody(request);
  if (!body.ok) {
    return respond({ ok: false, error: body.error }, body.status);
  }

  const parsed = parseAdminMessageAction(body.value);
  if (!parsed.ok) {
    return respond(
      {
        ok: false,
        error: "invalid_body",
        fields: parsed.fields,
        ...(parsed.message !== undefined ? { message: parsed.message } : {}),
      },
      400,
    );
  }

  const outcome = await executeAdminMessageAction({
    db,
    action: parsed.action,
    actorId: access.actor.id,
    now: new Date(),
  });
  return respond(outcome.body, outcome.status);
}

export async function POST(request: Request): Promise<Response> {
  try {
    return await handleAdminMessage(request);
  } catch (error) {
    if (error instanceof QueryInputError) {
      return respond({ ok: false, error: "invalid_request" }, 400);
    }
    logRouteFailure("/api/admin/messages", error);
    return respond({ ok: false, error: "internal_error" }, 500);
  }
}
