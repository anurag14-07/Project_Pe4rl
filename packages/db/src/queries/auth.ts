import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { accounts, sessions, users } from "../schema";
import { parseInput, UUID_REGEX } from "./cursor";

/**
 * Persistence helpers for Auth.js database sessions and GitHub identities.
 *
 * Security invariants:
 * - Users are keyed by GitHub's numeric ID (bigint in SQL, decimal string in TS).
 * - `login` and avatar are refreshed on every sign-in, including renames; a
 *   stale login held by another row is tombstoned in the same transaction.
 * - Account links accept only an allowlist of fields. OAuth access, refresh and
 *   ID tokens are never accepted here and never stored.
 */

const githubIdSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/, "must be a positive decimal GitHub ID")
  .refine((value) => BigInt(value) <= 9_223_372_036_854_775_807n, "GitHub ID out of range");

const githubLoginSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/, "must be a valid GitHub login");

const githubAvatarUrlSchema = z.string().url().max(1000).nullable();

const upsertGitHubUserSchema = z
  .object({
    githubId: githubIdSchema,
    login: githubLoginSchema,
    avatarUrl: githubAvatarUrlSchema,
    name: z.string().max(200).nullable().optional(),
  })
  .strict();

export type UpsertGitHubUserInput = z.input<typeof upsertGitHubUserSchema>;

const authUserByIdSchema = z.object({ userId: z.string().regex(UUID_REGEX) }).strict();
export type GetAuthUserByIdInput = z.input<typeof authUserByIdSchema>;

const authUserByAccountSchema = z
  .object({
    provider: z.string().min(1).max(100),
    providerAccountId: z.string().min(1).max(200),
  })
  .strict();
export type GetAuthUserByAccountInput = z.input<typeof authUserByAccountSchema>;

const authUserByEmailSchema = z.object({ email: z.string().min(3).max(320) }).strict();
export type GetAuthUserByEmailInput = z.input<typeof authUserByEmailSchema>;

/**
 * Strict allowlist for account links. `.strict()` rejects OAuth token fields
 * (`access_token`, `refresh_token`, `id_token`, etc.) before any DB write.
 */
const linkAccountSchema = z
  .object({
    provider: z.string().min(1).max(100),
    providerAccountId: z.string().min(1).max(200),
    userId: z.string().regex(UUID_REGEX),
    type: z.literal("oauth"),
    scope: z.string().max(500).nullable(),
  })
  .strict();
export type LinkAccountInput = z.input<typeof linkAccountSchema>;

const createAuthSessionSchema = z
  .object({
    sessionToken: z.string().min(1).max(512),
    userId: z.string().regex(UUID_REGEX),
    expires: z.date(),
  })
  .strict();
export type CreateAuthSessionInput = z.input<typeof createAuthSessionSchema>;

const sessionTokenSchema = z.object({ sessionToken: z.string().min(1).max(512) }).strict();
export type AuthSessionTokenInput = z.input<typeof sessionTokenSchema>;

const updateAuthSessionSchema = z
  .object({
    sessionToken: z.string().min(1).max(512),
    expires: z.date(),
  })
  .strict();
export type UpdateAuthSessionInput = z.input<typeof updateAuthSessionSchema>;

const bootstrapAdminRoleSchema = z
  .object({
    userId: z.string().regex(UUID_REGEX),
    adminGithubIds: z.array(githubIdSchema).max(1000),
  })
  .strict();
export interface BootstrapAdminRoleInput {
  readonly userId: string;
  readonly adminGithubIds: readonly string[];
}

export interface AuthUserRecord {
  readonly id: string;
  readonly githubId: string;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly image: string | null;
  readonly name: string | null;
  readonly email: string | null;
  readonly emailVerified: Date | null;
  readonly role: "user" | "reviewer" | "admin";
  readonly bannedAt: Date | null;
}

export interface AuthAccountRecord {
  readonly provider: string;
  readonly providerAccountId: string;
  readonly userId: string;
  readonly type: string;
  readonly scope: string | null;
}

export interface AuthSessionRecord {
  readonly sessionToken: string;
  readonly userId: string;
  readonly expires: Date;
}

type UserRow = typeof users.$inferSelect;
type SessionRow = typeof sessions.$inferSelect;

function toAuthUser(row: UserRow): AuthUserRecord {
  return {
    id: row.id,
    githubId: row.githubId.toString(),
    login: row.login,
    avatarUrl: row.avatarUrl,
    image: row.image,
    name: row.name,
    email: row.email,
    emailVerified: row.emailVerified,
    role: row.role,
    bannedAt: row.bannedAt,
  };
}

function toAuthSession(row: SessionRow): AuthSessionRecord {
  return {
    sessionToken: row.sessionToken,
    userId: row.userId,
    expires: row.expires,
  };
}

interface DbErrorInfo {
  readonly code: string | undefined;
  readonly constraint: string | undefined;
}

/** Walks Drizzle's `cause` chain to find the pg error code/constraint. */
function dbErrorInfo(error: unknown): DbErrorInfo {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth += 1) {
    const record = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof record.code === "string") {
      return {
        code: record.code,
        constraint: typeof record.constraint === "string" ? record.constraint : undefined,
      };
    }
    current = record.cause;
  }
  return { code: undefined, constraint: undefined };
}

const UPSERT_ATTEMPTS = 5;

function isRetryableUpsertError(info: DbErrorInfo): boolean {
  if (info.code === "40001" || info.code === "40P01") return true;
  return (
    info.code === "23505" &&
    (info.constraint === "users_login_key" ||
      info.constraint === "users_github_id_key" ||
      info.constraint === undefined)
  );
}

function tombstoneLogin(userId: string): string {
  // `~` cannot appear in a GitHub login, so this value can never be claimed by
  // a real account and is unique per row because it embeds the row UUID.
  return `~renamed:${userId}`;
}

/**
 * Create or refresh a user keyed by GitHub's numeric ID. Login, avatar and the
 * Auth.js `image` mirror are updated on every sign-in. If another row still
 * holds the incoming login (case-insensitive citext), it is tombstoned in the
 * same transaction before writing, and the transaction is retried on unique or
 * serialization conflicts. Banned users are returned unchanged.
 *
 * @example
 * await upsertGitHubUser(db, {
 *   githubId: "583231",
 *   login: "octocat",
 *   avatarUrl: "https://avatars.githubusercontent.com/u/583231",
 * });
 */
export async function upsertGitHubUser(
  db: Database,
  input: UpsertGitHubUserInput,
): Promise<AuthUserRecord> {
  const parsed = parseInput(upsertGitHubUserSchema, input);
  const githubId = BigInt(parsed.githubId);

  let lastError: unknown;
  for (let attempt = 0; attempt < UPSERT_ATTEMPTS; attempt += 1) {
    try {
      return await db.transaction(async (tx) => {
        const existingRows = await tx
          .select({ id: users.id, bannedAt: users.bannedAt })
          .from(users)
          .where(eq(users.githubId, githubId))
          .for("update");
        const existing = existingRows[0];

        if (existing !== undefined && existing.bannedAt !== null) {
          const [bannedRow] = await tx.select().from(users).where(eq(users.id, existing.id));
          if (bannedRow === undefined) {
            throw new Error("Banned user row disappeared inside transaction");
          }
          return toAuthUser(bannedRow);
        }

        if (existing === undefined) {
          // No target row is locked yet; lock any current holder of the login.
          const collisions = await tx
            .select({ id: users.id })
            .from(users)
            .where(eq(users.login, parsed.login))
            .for("update");
          for (const collision of collisions) {
            await tx
              .update(users)
              .set({ login: tombstoneLogin(collision.id) })
              .where(eq(users.id, collision.id));
          }
          const [inserted] = await tx
            .insert(users)
            .values({
              githubId,
              login: parsed.login,
              avatarUrl: parsed.avatarUrl,
              image: parsed.avatarUrl,
              name: parsed.name ?? null,
            })
            .returning();
          if (inserted === undefined) {
            throw new Error("User insert returned no row");
          }
          return toAuthUser(inserted);
        }

        const collisions = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.login, parsed.login), sql`${users.id} <> ${existing.id}`))
          .for("update");
        for (const collision of collisions) {
          await tx
            .update(users)
            .set({ login: tombstoneLogin(collision.id) })
            .where(eq(users.id, collision.id));
        }

        const [updated] = await tx
          .update(users)
          .set({
            login: parsed.login,
            avatarUrl: parsed.avatarUrl,
            image: parsed.avatarUrl,
            ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          })
          .where(eq(users.id, existing.id))
          .returning();
        if (updated === undefined) {
          throw new Error("User update returned no row");
        }
        return toAuthUser(updated);
      });
    } catch (error) {
      lastError = error;
      const info = dbErrorInfo(error);
      if (!isRetryableUpsertError(info)) {
        throw error;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("GitHub user upsert failed");
}

/** Look up a user by internal UUID. Returns null when absent. */
export async function getAuthUserById(
  db: Database,
  input: GetAuthUserByIdInput,
): Promise<AuthUserRecord | null> {
  const { userId } = parseInput(authUserByIdSchema, input);
  const [row] = await db.select().from(users).where(eq(users.id, userId));
  return row === undefined ? null : toAuthUser(row);
}

/** Look up the user linked to an OAuth account. */
export async function getAuthUserByAccount(
  db: Database,
  input: GetAuthUserByAccountInput,
): Promise<AuthUserRecord | null> {
  const parsed = parseInput(authUserByAccountSchema, input);
  const [row] = await db
    .select({ user: users })
    .from(accounts)
    .innerJoin(users, eq(accounts.userId, users.id))
    .where(
      and(
        eq(accounts.provider, parsed.provider),
        eq(accounts.providerAccountId, parsed.providerAccountId),
      ),
    )
    .limit(1);
  return row === undefined ? null : toAuthUser(row.user);
}

/** Look up a user by email (`citext`, case-insensitive). */
export async function getAuthUserByEmail(
  db: Database,
  input: GetAuthUserByEmailInput,
): Promise<AuthUserRecord | null> {
  const { email } = parseInput(authUserByEmailSchema, input);
  const [row] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return row === undefined ? null : toAuthUser(row);
}

/**
 * Link an OAuth account using only the allowlisted columns. Token fields are
 * rejected by the strict schema, never merely ignored. Re-linking the same
 * `(provider, providerAccountId)` is idempotent.
 */
export async function linkAccount(
  db: Database,
  input: LinkAccountInput,
): Promise<AuthAccountRecord> {
  const parsed = parseInput(linkAccountSchema, input);
  await db
    .insert(accounts)
    .values({
      provider: parsed.provider,
      providerAccountId: parsed.providerAccountId,
      userId: parsed.userId,
      type: parsed.type,
      scope: parsed.scope,
    })
    .onConflictDoNothing({ target: [accounts.provider, accounts.providerAccountId] });
  return parsed;
}

/** Create a database session row holding only an opaque session token. */
export async function createAuthSession(
  db: Database,
  input: CreateAuthSessionInput,
): Promise<AuthSessionRecord> {
  const parsed = parseInput(createAuthSessionSchema, input);
  const [row] = await db
    .insert(sessions)
    .values({
      sessionToken: parsed.sessionToken,
      userId: parsed.userId,
      expires: parsed.expires,
    })
    .returning();
  if (row === undefined) {
    throw new Error("Session insert returned no row");
  }
  return toAuthSession(row);
}

/** Look up a session by opaque token, excluding expired sessions and banned users. */
export async function getAuthSession(
  db: Database,
  input: AuthSessionTokenInput,
): Promise<AuthSessionRecord | null> {
  const { sessionToken } = parseInput(sessionTokenSchema, input);
  const [row] = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.sessionToken, sessionToken), sql`${sessions.expires} > now()`))
    .limit(1);
  return row === undefined ? null : toAuthSession(row);
}

/**
 * Resolve a session token to its session and user in one query. Expired
 * sessions and banned users are treated as signed out, revoking access
 * immediately without relying on the cookie.
 */
export async function getAuthSessionAndUser(
  db: Database,
  input: AuthSessionTokenInput,
): Promise<{ readonly session: AuthSessionRecord; readonly user: AuthUserRecord } | null> {
  const { sessionToken } = parseInput(sessionTokenSchema, input);
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.sessionToken, sessionToken),
        sql`${sessions.expires} > now()`,
        sql`${users.bannedAt} IS NULL`,
      ),
    )
    .limit(1);
  if (row === undefined) return null;
  return { session: toAuthSession(row.session), user: toAuthUser(row.user) };
}

/** Extend a session's expiry. Returns null when the session does not exist. */
export async function updateAuthSession(
  db: Database,
  input: UpdateAuthSessionInput,
): Promise<AuthSessionRecord | null> {
  const parsed = parseInput(updateAuthSessionSchema, input);
  const [row] = await db
    .update(sessions)
    .set({ expires: parsed.expires })
    .where(eq(sessions.sessionToken, parsed.sessionToken))
    .returning();
  return row === undefined ? null : toAuthSession(row);
}

/** Delete a session (sign-out / revocation). Returns the deleted session if present. */
export async function deleteAuthSession(
  db: Database,
  input: AuthSessionTokenInput,
): Promise<AuthSessionRecord | null> {
  const { sessionToken } = parseInput(sessionTokenSchema, input);
  const [row] = await db
    .delete(sessions)
    .where(eq(sessions.sessionToken, sessionToken))
    .returning();
  return row === undefined ? null : toAuthSession(row);
}

/**
 * Bootstrap the `admin` role from the server-side `ADMIN_GITHUB_IDS`
 * allow-list. Promotes a non-banned user only when their stored numeric GitHub
 * ID is in the allow-list; never demotes, never touches banned users and is
 * idempotent. Returns the current user record (or null when the user does not
 * exist). Authorization still requires an allow-list check on every request in
 * addition to the stored role.
 */
export async function bootstrapAdminRole(
  db: Database,
  input: BootstrapAdminRoleInput,
): Promise<AuthUserRecord | null> {
  const parsed = parseInput(bootstrapAdminRoleSchema, input);
  const [user] = await db.select().from(users).where(eq(users.id, parsed.userId)).limit(1);
  if (user === undefined) return null;
  if (user.bannedAt !== null || user.role === "admin") {
    return toAuthUser(user);
  }
  if (!parsed.adminGithubIds.includes(user.githubId.toString())) {
    return toAuthUser(user);
  }
  const [updated] = await db
    .update(users)
    .set({ role: "admin" })
    .where(eq(users.id, user.id))
    .returning();
  return updated === undefined ? null : toAuthUser(updated);
}
