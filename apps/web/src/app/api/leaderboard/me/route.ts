import {
  getLeaderboard,
  getLeaderboardPosition,
  InvalidCursorError,
  listLeaderboardLanguages,
} from "@osquest/db";
import { getClaimActor } from "@/lib/claim-auth";
import { getDb } from "@/lib/db";
import {
  LEADERBOARD_PAGE_SIZE,
  parseLeaderboardParams,
  searchParamsRecord,
} from "@/lib/gamification";

/**
 * Signed-in "jump to me" endpoint for the leaderboard. Returns the user's
 * absolute SQL rank and a keyset page starting at their row (startAtUserId,
 * never OFFSET). The public leaderboard page stays cacheable and auth-free;
 * only this endpoint resolves the session.
 */
export const dynamic = "force-dynamic";

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

export async function GET(request: Request): Promise<Response> {
  try {
    const access = await getClaimActor();
    if (access.kind === "unauthenticated") {
      return jsonResponse({ ok: false, error: "unauthenticated" }, 401);
    }
    if (access.kind === "banned") {
      return jsonResponse({ ok: false, error: "banned" }, 403);
    }

    const url = new URL(request.url);
    const params = parseLeaderboardParams(searchParamsRecord(url.searchParams));
    const db = getDb();

    let language: string | undefined;
    if (params.period === "language") {
      language = params.language;
      if (language === undefined) {
        const languages = await listLeaderboardLanguages(db);
        language = languages[0]?.language;
      }
      if (language === undefined) {
        return jsonResponse({
          ok: true,
          position: null,
          page: { items: [], nextCursor: null },
        });
      }
    }

    const board = {
      period: params.period,
      ...(params.period === "monthly" && params.month !== undefined ? { month: params.month } : {}),
      ...(params.period === "language" && language !== undefined ? { language } : {}),
    };

    const position = await getLeaderboardPosition(db, {
      ...board,
      userId: access.actor.id,
    });
    if (position === null) {
      return jsonResponse({
        ok: true,
        position: null,
        page: { items: [], nextCursor: null },
      });
    }

    const page = await getLeaderboard(db, {
      ...board,
      startAtUserId: access.actor.id,
      limit: LEADERBOARD_PAGE_SIZE,
    });
    return jsonResponse({ ok: true, position, page });
  } catch (error) {
    const isInvalidCursor =
      error instanceof InvalidCursorError ||
      (error instanceof Error && error.name === "InvalidCursorError");
    if (isInvalidCursor) {
      return jsonResponse({ ok: false, error: "invalid_cursor" }, 400);
    }
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[api/leaderboard/me] ${name}`);
    return jsonResponse({ ok: false, error: "internal_error" }, 500);
  }
}
