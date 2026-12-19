import { loadWebEnv } from "@osquest/config";
import { QueryInputError } from "@osquest/db";
import { revalidateTag } from "next/cache";
import {
  executeAdminSubmissionAction,
  parseAdminSubmissionAction,
  readSubmissionJsonBody,
  validateAdminSubmissionMutation,
} from "@/lib/admin-submissions";
import { getDb } from "@/lib/db";
import { getReviewerActor } from "@/lib/reviewer-auth";

/**
 * Curator submission decision endpoint (same-origin JSON POST only).
 *
 * Authorization is resolved fresh from Postgres for every request: stored
 * reviewer or allow-listed stored admin, never banned. Approve/reject are
 * idempotent and transactional in the database; `already` repeats never
 * revalidate or duplicate emails/outbox rows. No GitHub call happens here.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function respond(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

async function handleAdminSubmissions(request: Request): Promise<Response> {
  const env = loadWebEnv();
  const requestCheck = validateAdminSubmissionMutation({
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

  const access = await getReviewerActor();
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
        message: "You do not have permission to review submissions.",
      },
      403,
    );
  }

  const body = await readSubmissionJsonBody(request);
  if (!body.ok) {
    return respond({ ok: false, error: body.error }, body.status);
  }

  const now = new Date();
  const parsed = parseAdminSubmissionAction(body.value);
  if (!parsed.ok) {
    return respond({ ok: false, error: "invalid_body", fields: parsed.fields }, 400);
  }

  const outcome = await executeAdminSubmissionAction({
    db: getDb(),
    action: parsed.action,
    actorId: access.actor.id,
    now,
    siteUrl: env.SITE_URL,
  });

  if (outcome.body.ok && outcome.body.kind === "approved") {
    const fullName = outcome.body.submission.fullName.toLowerCase();
    for (const tag of ["home", "repo-page", "issues", `repo:${fullName}`]) {
      revalidateTag(tag, { expire: 0 });
    }
  }

  return respond(outcome.body, outcome.status);
}

export async function POST(request: Request): Promise<Response> {
  try {
    return await handleAdminSubmissions(request);
  } catch (error) {
    if (error instanceof QueryInputError) {
      return respond({ ok: false, error: "invalid_request" }, 400);
    }
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[admin/submissions] ${name}`);
    return respond({ ok: false, error: "internal_error" }, 500);
  }
}
