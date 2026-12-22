import { getSubmissionStatusForUser } from "@osquest/db";
import { z } from "zod";
import { getClaimActor } from "@/lib/claim-auth";
import { getDb } from "@/lib/db";
import { logRouteFailure } from "@/lib/logger";

/**
 * Owner-scoped live status for a My repo submission, polled by the form after
 * queueing. Postgres only: the worker drives queued/checking/checked/failed and
 * curator decisions; this endpoint never calls GitHub.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idSchema = z.string().regex(UUID_PATTERN, "must be a UUID");

function respond(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

export async function GET(request: Request): Promise<Response> {
  try {
    const access = await getClaimActor();
    if (access.kind === "unauthenticated") {
      return respond({ ok: false, error: "unauthenticated" }, 401);
    }
    if (access.kind === "banned") {
      return respond({ ok: false, error: "banned" }, 403);
    }

    const id = new URL(request.url).searchParams.get("id");
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) {
      return respond({ ok: false, error: "invalid_request" }, 400);
    }

    const row = await getSubmissionStatusForUser(getDb(), {
      submissionId: parsed.data,
      userId: access.actor.id,
    });
    if (row === null) return respond({ ok: false, error: "not_found" }, 404);

    return respond({
      ok: true,
      submission: {
        id: row.id,
        projectName: row.projectName,
        status: row.status,
        checkState: row.checkState,
        rejectReason: row.rejectReason,
        decisionMessage: row.decisionMessage,
        updatedAt: row.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    logRouteFailure("/api/submissions/status", error);
    return respond({ ok: false, error: "internal_error" }, 500);
  }
}
