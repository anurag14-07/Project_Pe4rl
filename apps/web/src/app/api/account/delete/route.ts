import { loadWebEnv } from "@osquest/config";
import { deleteAccount, QueryInputError } from "@osquest/db";
import { z } from "zod";
import { getAuth } from "@/auth";
import { ACCOUNT_DELETE_BODY_SCHEMA_LIMIT } from "@/lib/account";
import { getClaimActor } from "@/lib/claim-auth";
import { getDb } from "@/lib/db";
import {
  jsonErrorResponse,
  rateLimitedResponse,
  readBoundedJsonBody,
  validateSameOriginJsonMutation,
} from "@/lib/http-boundary";
import { checkAccountRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

/**
 * Owner account deletion (`POST /api/account/delete`, same-origin JSON
 * `{ confirm: "DELETE" }`).
 *
 * Deletion is transactional and idempotent in the database: the user row is
 * anonymized into a tombstone while claims, ledger rows, submissions and audit
 * history keep their UUID references. Sessions are deleted in the same
 * transaction; the browser session cookie is cleared best-effort afterwards.
 */
export const dynamic = "force-dynamic";

const bodySchema = z.object({ confirm: z.literal("DELETE") }).strict();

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
      return jsonErrorResponse(requestCheck.status, requestCheck.error);
    }

    const access = await getClaimActor();
    if (access.kind === "unauthenticated") {
      return jsonErrorResponse(401, "unauthenticated");
    }
    if (access.kind === "banned") {
      return jsonErrorResponse(403, "banned");
    }

    const db = getDb();
    const limit = await checkAccountRateLimit(db, {
      action: "delete",
      userId: access.actor.id,
      ip: clientIpFromHeaders(request.headers),
    });
    if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);

    const body = await readBoundedJsonBody(request, ACCOUNT_DELETE_BODY_SCHEMA_LIMIT);
    if (!body.ok) {
      return jsonErrorResponse(body.status, body.error);
    }
    const parsed = bodySchema.safeParse(body.value);
    if (!parsed.success) {
      return jsonErrorResponse(400, "invalid_body", {
        body: { ok: false, error: "invalid_body", fields: ["confirm"] },
      });
    }

    const result = await deleteAccount(db, {
      userId: access.actor.id,
      now: new Date(),
    });
    if (result.kind === "not_found") {
      return jsonErrorResponse(404, "account_not_found");
    }

    // The database session is already gone, so the cookie is inert. Clearing it
    // keeps the browser tidy even if Auth.js sign-out fails.
    try {
      await getAuth().signOut({ redirect: false });
    } catch (error) {
      const name = error instanceof Error ? error.name : "UnknownError";
      console.error(`[api/account/delete] signout_failed ${name}`);
    }

    return Response.json(
      { ok: true, deleted: true, kind: result.kind },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof QueryInputError) {
      return jsonErrorResponse(400, "invalid_request");
    }
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[api/account/delete] ${name}`);
    return jsonErrorResponse(500, "internal_error");
  }
}
