import { loadWebEnv } from "@osquest/config";
import { bootstrapAdminRole, getAuthUserById, getUserTotals } from "@osquest/db";
import { cache } from "react";
import { getAuth } from "@/auth";
import { evaluateAdminAccess, sessionUserId } from "./admin-access";
import { getDb } from "./db";
import { formatPoints, tierForPoints } from "./gamification";

/**
 * Fresh, request-scoped signed-in viewer for the public shell (header avatar
 * inbox, home EXP chip). Never trusts session claims: the user row is loaded
 * from Postgres, banned/deleted users become signed out, and admin status is
 * derived from both the stored role and `ADMIN_GITHUB_IDS` allow-list.
 *
 * Cached per request with React `cache` so the layout and page share one
 * lookup. Returns null for signed-out visitors and never writes for them.
 */
export interface Viewer {
  readonly id: string;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly expTotal: string;
  readonly expTotalFormatted: string;
  readonly tierKey: string;
  readonly tierName: string;
  readonly isAdmin: boolean;
}

export const getViewer = cache(async (): Promise<Viewer | null> => {
  const session = await getAuth().auth();
  const userId = sessionUserId(session);
  if (userId === null) return null;

  const env = loadWebEnv();
  const db = getDb();
  const fresh = await getAuthUserById(db, { userId });
  if (fresh === null || fresh.bannedAt !== null) return null;

  let user = fresh;
  if (fresh.role !== "admin" && env.ADMIN_GITHUB_IDS.includes(fresh.githubId)) {
    const bootstrapped = await bootstrapAdminRole(db, {
      userId: fresh.id,
      adminGithubIds: env.ADMIN_GITHUB_IDS,
    });
    if (bootstrapped !== null) user = bootstrapped;
  }

  const totals = await getUserTotals(db, { userId });
  const tier = tierForPoints(totals.allTimePoints);
  const isAdmin =
    evaluateAdminAccess({ user, adminGithubIds: env.ADMIN_GITHUB_IDS }).kind === "admin";

  return {
    id: user.id,
    login: user.login,
    avatarUrl: user.avatarUrl ?? user.image,
    expTotal: totals.allTimePoints,
    expTotalFormatted: formatPoints(totals.allTimePoints),
    tierKey: tier.key,
    tierName: tier.name,
    isAdmin,
  };
});

/**
 * Fail-closed viewer lookup for chrome that can render signed-out while the
 * session/database resolves. Cached per request so header, footer and page
 * slots share one lookup and one swallowed error.
 */
export const getViewerSafe = cache(async (): Promise<Viewer | null> => {
  try {
    return await getViewer();
  } catch {
    return null;
  }
});
