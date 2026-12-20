import { loadWebEnv } from "@osquest/config";
import { QueryInputError } from "@osquest/db";
import { getClaimActor } from "@/lib/claim-auth";
import { getDb } from "@/lib/db";
import {
  rateLimitedResponse,
  readBoundedJsonBody,
  validateSameOriginJsonMutation,
} from "@/lib/http-boundary";
import { checkSubmissionRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";
import {
  executeSubmissionAction,
  parseSubmissionRequest,
  SUBMISSION_MAX_BODY_BYTES,
} from "@/lib/submissions";

/**
 * Submission endpoint (same-origin JSON POST only).
 *
 * Defenses in order: origin/host/content-type/`Sec-Fetch-Site` check, fresh
 * database-backed user identity (non-banned), bounded JSON body, strict zod
 * validation, then the durable queued submission row + audit_log insert.
 * No GitHub API call happens here; the worker's `check-submissions` job fetches
 * facts/gates asynchronously and queues notification emails in the outbox.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function respond(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

async function handleSubmit(request: Request): Promise<Response> {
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
    return respond({ ok: false, error: requestCheck.error }, requestCheck.status);
  }

  const access = await getClaimActor();
  if (access.kind === "unauthenticated") {
    return respond(
      {
        ok: false,
        error: "unauthenticated",
        message: "Sign in with GitHub to submit a repository.",
      },
      401,
    );
  }
  if (access.kind === "banned") {
    return respond(
      { ok: false, error: "banned", message: "Submissions are unavailable for this account." },
      403,
    );
  }

  const db = getDb();
  const decision = await checkSubmissionRateLimit(db, {
    userId: access.actor.id,
    ip: clientIpFromHeaders(request.headers),
  });
  if (!decision.allowed) return rateLimitedResponse(decision.retryAfterSeconds);

  const body = await readBoundedJsonBody(request, SUBMISSION_MAX_BODY_BYTES);
  if (!body.ok) {
    return respond({ ok: false, error: body.error }, body.status);
  }

  const parsed = parseSubmissionRequest(body.value);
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

  const outcome = await executeSubmissionAction({
    db,
    actorId: access.actor.id,
    action: parsed.action,
    now: new Date(),
  });
  return respond(outcome.body, outcome.status);
}

export async function POST(request: Request): Promise<Response> {
  try {
    return await handleSubmit(request);
  } catch (error) {
    if (error instanceof QueryInputError) {
      return respond({ ok: false, error: "invalid_request" }, 400);
    }
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[submissions] ${name}`);
    return respond({ ok: false, error: "internal_error" }, 500);
  }
}
