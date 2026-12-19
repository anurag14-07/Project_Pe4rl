import { getAuthUserById } from "@osquest/db";
import { getAuth } from "@/auth";
import { sessionUserId } from "./admin-access";
import { getDb } from "./db";

/**
 * Fresh server-side identity for claim endpoints and the claims page.
 *
 * Never trusts session fields for bans or identity: resolves the session's
 * internal user UUID against Postgres on every request and fails closed
 * (signed out) when the user row is gone or banned.
 */

export interface ClaimActor {
  readonly id: string;
  readonly login: string;
  readonly githubId: string;
}

export type ClaimAccessResult =
  | { readonly kind: "authenticated"; readonly actor: ClaimActor }
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "banned" };

export interface ClaimAccessUser {
  readonly id: string;
  readonly login: string;
  readonly githubId: string;
  readonly bannedAt: Date | null;
}

export function evaluateClaimAccess(user: ClaimAccessUser | null): ClaimAccessResult {
  if (user === null) return { kind: "unauthenticated" };
  if (user.bannedAt !== null) return { kind: "banned" };
  return {
    kind: "authenticated",
    actor: { id: user.id, login: user.login, githubId: user.githubId },
  };
}

export async function getClaimActor(): Promise<ClaimAccessResult> {
  const session = await getAuth().auth();
  const userId = sessionUserId(session);
  if (userId === null) return { kind: "unauthenticated" };
  const fresh = await getAuthUserById(getDb(), { userId });
  return evaluateClaimAccess(fresh);
}
