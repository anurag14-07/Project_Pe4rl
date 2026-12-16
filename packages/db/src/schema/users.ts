import { sql } from "drizzle-orm";
import {
  bigint,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { userRoleEnum } from "./enums";
import { citext } from "./types";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

/**
 * GitHub identity plus the nullable profile fields the Auth.js Drizzle adapter
 * expects (name/email/emailVerified/image). login is unique; because a GitHub
 * user can rename their account, the Part 07 login upsert must clear a stale
 * login on another row before writing a login that is already taken.
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    githubId: bigint("github_id", { mode: "bigint" }).notNull(),
    login: citext("login").notNull(),
    avatarUrl: text("avatar_url"),
    role: userRoleEnum("role").notNull().default("user"),
    name: text("name"),
    email: citext("email"),
    emailVerified: timestamp("email_verified", { withTimezone: true, mode: "date" }),
    image: text("image"),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
    bannedAt: timestamp("banned_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("users_github_id_key").on(table.githubId),
    uniqueIndex("users_login_key").on(table.login),
    uniqueIndex("users_email_key").on(table.email).where(sql`${table.email} IS NOT NULL`),
  ],
);

/**
 * Auth.js account link. Deliberately has no access_token, refresh_token,
 * id_token, token_type, expires_at or session_state columns: OAuth tokens are
 * never persisted (AGENTS.md rule 7).
 */
export const accounts = pgTable(
  "accounts",
  {
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    scope: text("scope"),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    primaryKey({
      name: "accounts_pkey",
      columns: [table.provider, table.providerAccountId],
    }),
    index("accounts_user_id_idx").on(table.userId),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    sessionToken: text("session_token").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expires: timestamp("expires", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId)],
);

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamptz("created_at"),
  },
  (table) => [
    primaryKey({
      name: "verification_tokens_pkey",
      columns: [table.identifier, table.token],
    }),
  ],
);
