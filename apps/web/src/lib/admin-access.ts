import type { AuthUserRecord } from "@osquest/db";

/**
 * Pure admin authorization policy.
 *
 * Authorization requires BOTH the stored `admin` role and membership in the
 * server-side `ADMIN_GITHUB_IDS` allow-list. A session by itself is never
 * enough: callers must resolve a fresh database user before evaluating this.
 */

export interface AdminActor {
  readonly id: string;
  readonly githubId: string;
  readonly login: string;
}

export type AdminActorResult =
  | { readonly kind: "admin"; readonly actor: AdminActor }
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "forbidden" };

export type AdminAccessUser = Pick<
  AuthUserRecord,
  "id" | "githubId" | "login" | "role" | "bannedAt"
>;

export interface EvaluateAdminAccessInput {
  readonly user: AdminAccessUser | null;
  readonly adminGithubIds: readonly string[];
}

export function evaluateAdminAccess({
  user,
  adminGithubIds,
}: EvaluateAdminAccessInput): AdminActorResult {
  if (user === null) return { kind: "unauthenticated" };
  if (user.bannedAt !== null) return { kind: "forbidden" };
  if (user.role !== "admin") return { kind: "forbidden" };
  if (!adminGithubIds.includes(user.githubId)) return { kind: "forbidden" };
  return {
    kind: "admin",
    actor: { id: user.id, githubId: user.githubId, login: user.login },
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Extracts the internal user UUID from an Auth.js session object. Anything
 * that is not a well-formed UUID is treated as signed out (fail closed).
 */
export function sessionUserId(session: unknown): string | null {
  if (typeof session !== "object" || session === null) return null;
  const user = (session as { user?: unknown }).user;
  if (typeof user !== "object" || user === null) return null;
  const id = (user as { id?: unknown }).id;
  return typeof id === "string" && UUID_PATTERN.test(id) ? id : null;
}
