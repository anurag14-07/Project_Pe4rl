import { loadWebEnv } from "@osquest/config";
import { bootstrapAdminRole, getAuthUserById } from "@osquest/db";
import { getAuth } from "@/auth";
import { evaluateReviewerAccess, type ReviewerActorResult, sessionUserId } from "./admin-access";
import { getDb } from "./db";

/**
 * Fresh server-side guard for submission review pages and APIs.
 *
 * Never trusts session claims: loads the user row from Postgres on every
 * request, bootstrap-promotes allow-listed non-banned users as `/admin` does,
 * and accepts a stored `reviewer` role or an allow-listed stored `admin`.
 */
export async function getReviewerActor(): Promise<ReviewerActorResult> {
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

  return evaluateReviewerAccess({ user, adminGithubIds: env.ADMIN_GITHUB_IDS });
}
