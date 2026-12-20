import { loadWebEnv } from "@osquest/config";
import { QueryInputError } from "@osquest/db";
import { getAdminActor } from "@/lib/admin-auth";
import {
  executeAdminSystemAction,
  parseAdminSystemAction,
  readSystemJsonBody,
  validateAdminSystemMutation,
} from "@/lib/admin-system";
import { getDb } from "@/lib/db";
import { rateLimitedResponse } from "@/lib/http-boundary";
import { checkAdminMutationRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

/**
 * Admin system actions endpoint (same-origin JSON POST only, admin-only).
 *
 * Strict allow-listed stored-admin guard; reviewers cannot ban/unban or edit
 * roles. Each mutation is idempotent, audit-logged by the database helper and
 * rejects self-modification.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function respond(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

async function handleAdminSystem(request: Request): Promise<Response> {
  const env = loadWebEnv();
  const requestCheck = validateAdminSystemMutation({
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
      { ok: false, error: "forbidden", message: "Only administrators can manage users." },
      403,
    );
  }

  const db = getDb();
  const limit = await checkAdminMutationRateLimit(db, {
    userId: access.actor.id,
    ip: clientIpFromHeaders(request.headers),
  });
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);

  const body = await readSystemJsonBody(request);
  if (!body.ok) {
    return respond({ ok: false, error: body.error }, body.status);
  }

  const parsed = parseAdminSystemAction(body.value);
  if (!parsed.ok) {
    return respond({ ok: false, error: "invalid_body", fields: parsed.fields }, 400);
  }

  const outcome = await executeAdminSystemAction({
    db,
    action: parsed.action,
    actorId: access.actor.id,
    now: new Date(),
  });
  return respond(outcome.body, outcome.status);
}

export async function POST(request: Request): Promise<Response> {
  try {
    return await handleAdminSystem(request);
  } catch (error) {
    if (error instanceof QueryInputError) {
      return respond({ ok: false, error: "invalid_request" }, 400);
    }
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[admin/system] ${name}`);
    return respond({ ok: false, error: "internal_error" }, 500);
  }
}
