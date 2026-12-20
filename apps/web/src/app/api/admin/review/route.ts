import { loadWebEnv } from "@osquest/config";
import { QueryInputError } from "@osquest/db";
import { revalidateTag } from "next/cache";
import { getAdminActor } from "@/lib/admin-auth";
import {
  executeAdminReviewAction,
  parseAdminReviewAction,
  readJsonBody,
  validateAdminMutationRequest,
} from "@/lib/admin-review";
import { getDb } from "@/lib/db";
import { rateLimitedResponse } from "@/lib/http-boundary";
import { checkAdminMutationRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

/**
 * Admin review mutation endpoint (same-origin JSON POST only).
 *
 * Defenses in order: origin/host/content-type/`Sec-Fetch-Site` check, fresh
 * database-backed admin authorization (never trusts the session role), bounded
 * JSON body, strict zod action validation, typed DB transition, audit trail and
 * targeted tag revalidation for non-no-op transitions.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function respond(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

async function handleAdminReview(request: Request): Promise<Response> {
  const env = loadWebEnv();
  const requestCheck = validateAdminMutationRequest({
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
        message: "You do not have permission to review repositories.",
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

  const body = await readJsonBody(request);
  if (!body.ok) {
    return respond({ ok: false, error: body.error }, body.status);
  }

  const now = new Date();
  const parsed = parseAdminReviewAction(body.value, now);
  if (!parsed.ok) {
    return respond({ ok: false, error: "invalid_body", fields: parsed.fields }, 400);
  }

  const outcome = await executeAdminReviewAction({
    db,
    action: parsed.action,
    actorId: access.actor.id,
    now,
  });

  if (outcome.body.ok && outcome.body.kind !== "already") {
    const repoTag = `repo:${outcome.body.repo.fullName.toLowerCase()}`;
    for (const tag of ["home", "repo-page", "issues", repoTag]) {
      revalidateTag(tag, { expire: 0 });
    }
  }

  return respond(outcome.body, outcome.status);
}

export async function POST(request: Request): Promise<Response> {
  try {
    return await handleAdminReview(request);
  } catch (error) {
    if (error instanceof QueryInputError) {
      return respond({ ok: false, error: "invalid_request" }, 400);
    }
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[admin/review] ${name}`);
    return respond({ ok: false, error: "internal_error" }, 500);
  }
}
