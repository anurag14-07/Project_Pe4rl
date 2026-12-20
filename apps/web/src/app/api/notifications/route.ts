import { loadWebEnv } from "@osquest/config";
import {
  listUnreadNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  QueryInputError,
} from "@osquest/db";
import { getClaimActor } from "@/lib/claim-auth";
import { getDb } from "@/lib/db";
import {
  NOTIFICATION_TOAST_LIMIT,
  type NotificationView,
  parseNotificationMutation,
  safeNotificationHref,
} from "@/lib/gamification";
import {
  rateLimitedResponse,
  readBoundedJsonBody,
  validateSameOriginJsonMutation,
} from "@/lib/http-boundary";
import { checkNotificationRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

/**
 * Lightweight in-app notifications for the signed-in owner.
 *
 * GET returns only the newest unread notifications and never leaks payloads or
 * email state. POST accepts same-origin JSON `{action:"read", id}` or
 * `{action:"read_all"}`; both mutations are idempotent and ownership-scoped.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

export async function GET(): Promise<Response> {
  try {
    const access = await getClaimActor();
    if (access.kind === "unauthenticated") {
      return jsonResponse({ ok: false, error: "unauthenticated" }, 401);
    }
    if (access.kind === "banned") {
      return jsonResponse({ ok: false, error: "banned" }, 403);
    }

    const db = getDb();
    const readLimit = await checkNotificationRateLimit(db, {
      action: "read",
      userId: access.actor.id,
    });
    if (!readLimit.allowed) return rateLimitedResponse(readLimit.retryAfterSeconds);

    const rows = await listUnreadNotifications(db, {
      userId: access.actor.id,
      limit: NOTIFICATION_TOAST_LIMIT,
    });
    const notifications: NotificationView[] = rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      href: safeNotificationHref(row.href),
      createdAt: row.createdAt,
    }));
    return jsonResponse({ ok: true, notifications });
  } catch (error) {
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[api/notifications] GET ${name}`);
    return jsonResponse({ ok: false, error: "internal_error" }, 500);
  }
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
      return jsonResponse({ ok: false, error: requestCheck.error }, requestCheck.status);
    }

    const access = await getClaimActor();
    if (access.kind === "unauthenticated") {
      return jsonResponse({ ok: false, error: "unauthenticated" }, 401);
    }
    if (access.kind === "banned") {
      return jsonResponse({ ok: false, error: "banned" }, 403);
    }

    const db = getDb();
    const writeLimit = await checkNotificationRateLimit(db, {
      action: "write",
      userId: access.actor.id,
      ip: clientIpFromHeaders(request.headers),
    });
    if (!writeLimit.allowed) return rateLimitedResponse(writeLimit.retryAfterSeconds);

    const body = await readBoundedJsonBody(request);
    if (!body.ok) {
      return jsonResponse({ ok: false, error: body.error }, body.status);
    }
    const parsed = parseNotificationMutation(body.value);
    if (!parsed.ok) {
      return jsonResponse({ ok: false, error: "invalid_body", fields: parsed.fields }, 400);
    }

    const now = new Date();
    if (parsed.data.action === "read") {
      const outcome = await markNotificationRead(db, {
        userId: access.actor.id,
        notificationId: parsed.data.id,
        now,
      });
      if (outcome.kind === "not_found") {
        return jsonResponse({ ok: false, error: "not_found" }, 404);
      }
      return jsonResponse({ ok: true });
    }

    const updated = await markAllNotificationsRead(db, { userId: access.actor.id, now });
    return jsonResponse({ ok: true, updated });
  } catch (error) {
    if (error instanceof QueryInputError) {
      return jsonResponse({ ok: false, error: "invalid_request" }, 400);
    }
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[api/notifications] POST ${name}`);
    return jsonResponse({ ok: false, error: "internal_error" }, 500);
  }
}
