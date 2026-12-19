import { loadWebEnv } from "@osquest/config";
import { bootstrapAdminRole, getAuthUserById } from "@osquest/db";
import { getAuth } from "@/auth";
import { type AdminActorResult, evaluateAdminAccess, sessionUserId } from "./admin-access";
import { getDb } from "./db";

/**
 * Fresh server-side admin guard for `/admin` and `/api/admin/review`.
 *
 * Never trusts the session payload's role: it loads the user row from Postgres
 * on every request, promotes allow-listed non-banned users to `admin` when
 * needed, and requires the stored role AND `ADMIN_GITHUB_IDS` membership.
 */
export async function getAdminActor(): Promise<AdminActorResult> {
  const session = await getAuth().auth();
  const userId = sessionUserId(session);
  if (userId === null) return { kind: "unauthenticated" };

  const env = loadWebEnv();
  const db = getDb();
  const fresh = await getAuthUserById(db, { userId });
  if (fresh === null) return { kind: "unauthenticated" };

  let user = fresh;
  if (fresh.bannedAt === null && env.ADMIN_GITHUB_IDS.includes(fresh.githubId)) {
    const bootstrapped = await bootstrapAdminRole(db, {
      userId: fresh.id,
      adminGithubIds: env.ADMIN_GITHUB_IDS,
    });
    if (bootstrapped !== null) user = bootstrapped;
  }

  return evaluateAdminAccess({ user, adminGithubIds: env.ADMIN_GITHUB_IDS });
}
