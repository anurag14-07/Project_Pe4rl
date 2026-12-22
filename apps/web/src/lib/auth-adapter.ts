import {
  type AuthUserRecord,
  createAuthSession,
  type Database,
  deleteAuthSession,
  getAuthSessionAndUser,
  getAuthUserByAccount,
  getAuthUserByEmail,
  getAuthUserById,
  linkAccount as linkAuthAccount,
  QueryInputError,
  updateAuthSession,
  upsertGitHubUser,
} from "@osquest/db";
import type { Adapter, AdapterAccount, AdapterUser } from "next-auth/adapters";
import { z } from "zod";

/**
 * Auth.js database adapter backed by the typed `@osquest/db` helpers.
 *
 * Security invariants:
 * - OAuth tokens never reach the database: `linkAccount` projects only the
 *   allowlisted columns and drops `access_token`, `refresh_token`, `id_token`,
 *   expiry and token type.
 * - Banned users and expired sessions are treated as signed out by
 *   `getAuthSessionAndUser` (enforced in SQL).
 * - Users are keyed by GitHub's numeric ID via `upsertGitHubUser`; sign-in is
 *   GitHub OAuth only (no magic links or email account linking).
 */

export type OsQuestAuthRole = AuthUserRecord["role"];

export interface OsQuestAdapterUser extends AdapterUser {
  githubId: string;
  login: string;
  avatarUrl: string | null;
  role: OsQuestAuthRole;
  bannedAt: Date | null;
}

const adapterUserInputSchema = z.object({
  githubId: z.string().regex(/^[1-9][0-9]{0,18}$/),
  login: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/),
  avatarUrl: z.string().url().max(1000).nullable().optional(),
  name: z.string().max(200).nullable().optional(),
});

function toAdapterUser(record: AuthUserRecord): OsQuestAdapterUser {
  return {
    id: record.id,
    // Auth.js requires a string here; the database column stays nullable and
    // the session callback maps an empty placeholder back to null.
    email: record.email ?? "",
    emailVerified: record.emailVerified,
    name: record.name,
    image: record.image,
    githubId: record.githubId,
    login: record.login,
    avatarUrl: record.avatarUrl,
    role: record.role,
    bannedAt: record.bannedAt,
  };
}

export function createAuthAdapter(db: Database): Adapter {
  return {
    async createUser(user) {
      const parsed = adapterUserInputSchema.safeParse(user);
      if (!parsed.success) {
        throw new QueryInputError("Invalid GitHub profile in createUser");
      }
      const record = await upsertGitHubUser(db, {
        githubId: parsed.data.githubId,
        login: parsed.data.login,
        avatarUrl: parsed.data.avatarUrl ?? null,
        ...(typeof parsed.data.name === "string" ? { name: parsed.data.name } : {}),
      });
      if (record.bannedAt !== null) {
        // A banned row already exists for this GitHub ID. The sign-in callback
        // runs before createUser for linked accounts, so this closes the
        // unlinked-account path too.
        throw new Error("Account suspended");
      }
      return toAdapterUser(record);
    },

    async getUser(id) {
      const record = await getAuthUserById(db, { userId: id });
      return record === null ? null : toAdapterUser(record);
    },

    async getUserByEmail(email) {
      const record = await getAuthUserByEmail(db, { email });
      return record === null ? null : toAdapterUser(record);
    },

    async getUserByAccount(account) {
      const record = await getAuthUserByAccount(db, {
        provider: account.provider,
        providerAccountId: account.providerAccountId,
      });
      return record === null ? null : toAdapterUser(record);
    },

    async updateUser(user) {
      // Profile refreshes happen through `upsertGitHubUser` on every GitHub
      // sign-in. Auth.js requires this method for database sessions, but the
      // GitHub OAuth flow does not call it; keep it a safe read-only echo.
      const record = await getAuthUserById(db, { userId: user.id });
      if (record === null) {
        throw new Error("User not found");
      }
      return toAdapterUser(record);
    },

    async linkAccount(account: AdapterAccount) {
      if (account.type !== "oauth") {
        throw new QueryInputError("Only OAuth accounts can be linked");
      }
      // Project only allowlisted columns. Account tokens are intentionally
      // dropped here and never passed to the database helper.
      await linkAuthAccount(db, {
        provider: account.provider,
        providerAccountId: account.providerAccountId,
        userId: account.userId,
        type: "oauth",
        scope: typeof account.scope === "string" ? account.scope : null,
      });
    },

    async createSession(session) {
      return createAuthSession(db, {
        sessionToken: session.sessionToken,
        userId: session.userId,
        expires: session.expires,
      });
    },

    async getSessionAndUser(sessionToken) {
      const result = await getAuthSessionAndUser(db, { sessionToken });
      if (result === null) return null;
      return {
        session: {
          sessionToken: result.session.sessionToken,
          userId: result.session.userId,
          expires: result.session.expires,
        },
        user: toAdapterUser(result.user),
      };
    },

    async updateSession(session) {
      if (!(session.expires instanceof Date) || Number.isNaN(session.expires.getTime())) {
        return null;
      }
      return updateAuthSession(db, {
        sessionToken: session.sessionToken,
        expires: session.expires,
      });
    },

    async deleteSession(sessionToken) {
      return deleteAuthSession(db, { sessionToken });
    },
  };
}
