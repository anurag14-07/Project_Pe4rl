import type { WebEnv } from "@osquest/config";
import { type Database, ensureWelcomeNotification } from "@osquest/db";
import type { NextAuthConfig, Session, User } from "next-auth";
import GitHub from "next-auth/providers/github";
import { z } from "zod";
import { createAuthAdapter, type OsQuestAdapterUser } from "./auth-adapter";
import { resolveAuthRedirect } from "./callback-url";
import { siteUrlUsesHttps } from "./security-headers";

export type AuthEnv = Pick<
  WebEnv,
  "AUTH_SECRET" | "AUTH_GITHUB_ID" | "AUTH_GITHUB_SECRET" | "SITE_URL"
>;

/**
 * Explicit hardened Auth.js cookie settings. SameSite=Lax is required for the
 * OAuth state/PKCE cookies (GitHub redirects back cross-site) and keeps the
 * session usable when following an external link. Every cookie is HttpOnly,
 * scoped to `/`, and Secure with `__Secure-`/`__Host-` names when the site URL
 * is HTTPS. Short-lived OAuth handshake cookies expire after 15 minutes.
 */
export function createStrictAuthCookies(
  useSecureCookies: boolean,
): NonNullable<NextAuthConfig["cookies"]> {
  const securePrefix = useSecureCookies ? "__Secure-" : "";
  const hostPrefix = useSecureCookies ? "__Host-" : "";
  const baseOptions = {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: useSecureCookies,
  };
  const handshakeOptions = { ...baseOptions, maxAge: 15 * 60 };
  return {
    sessionToken: {
      name: `${securePrefix}authjs.session-token`,
      options: { ...baseOptions },
    },
    callbackUrl: {
      name: `${securePrefix}authjs.callback-url`,
      options: { ...baseOptions },
    },
    csrfToken: {
      name: `${hostPrefix}authjs.csrf-token`,
      options: { ...baseOptions },
    },
    pkceCodeVerifier: {
      name: `${securePrefix}authjs.pkce.code_verifier`,
      options: { ...handshakeOptions },
    },
    state: {
      name: `${securePrefix}authjs.state`,
      options: { ...handshakeOptions },
    },
    nonce: {
      name: `${securePrefix}authjs.nonce`,
      options: { ...baseOptions },
    },
    webauthnChallenge: {
      name: `${securePrefix}authjs.challenge`,
      options: { ...handshakeOptions },
    },
  };
}

const githubIdSchema = z
  .union([
    z
      .number()
      .int()
      .positive()
      .refine((value) => Number.isSafeInteger(value), "GitHub ID out of safe integer range")
      .transform((value) => value.toString()),
    z.string().regex(/^[1-9][0-9]{0,18}$/),
  ])
  .refine((value) => BigInt(value) <= 9_223_372_036_854_775_807n, "GitHub ID out of range");

const githubProfileSchema = z.object({
  id: githubIdSchema,
  login: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/),
  avatar_url: z
    .string()
    .url()
    .max(1000)
    .refine((value) => {
      const protocol = new URL(value).protocol;
      return protocol === "https:" || protocol === "http:";
    }, "avatar_url must be an http(s) URL")
    .nullable()
    .optional(),
  name: z.string().max(200).nullable().optional(),
  email: z
    .union([z.string().email().max(320), z.literal("")])
    .nullable()
    .optional()
    .transform((value) => (value === "" ? null : (value ?? null))),
});

export interface GitHubOAuthIdentity {
  readonly id: string;
  readonly login: string;
  readonly name: string;
  readonly avatarUrl: string | null;
  readonly email: string | null;
}

/**
 * Validates the untrusted GitHub `/user` profile at the OAuth boundary. The
 * numeric GitHub ID is immediately normalized to a decimal string and never
 * used as a JS number afterwards.
 */
export function parseGitHubOAuthProfile(profile: unknown): GitHubOAuthIdentity {
  const parsed = githubProfileSchema.parse(profile);
  return {
    id: parsed.id,
    login: parsed.login,
    name: parsed.name ?? parsed.login,
    avatarUrl: parsed.avatar_url ?? null,
    email: parsed.email,
  };
}

/**
 * Minimal Auth.js logger. Provider errors can contain request metadata or
 * token-ish payloads in their message/stack, so only the error type name and
 * warning code are logged; debug logging is disabled entirely.
 */
export function createSafeAuthLogger(
  sink: Pick<Console, "warn" | "error"> = console,
): NonNullable<NextAuthConfig["logger"]> {
  return {
    warn(code) {
      sink.warn(`[auth] warning: ${String(code)}`);
    },
    error(error) {
      sink.error(`[auth] error: ${error.name}`);
    },
    debug() {
      // Intentionally empty: Auth.js debug logs include auth result metadata.
    },
  };
}

export interface CreateAuthConfigInput {
  readonly env: AuthEnv;
  readonly db: Database;
}

export function createAuthConfig({ env, db }: CreateAuthConfigInput): NextAuthConfig {
  const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return {
    secret: env.AUTH_SECRET,
    trustHost: true,
    debug: false,
    logger: createSafeAuthLogger(),
    cookies: createStrictAuthCookies(siteUrlUsesHttps(env.SITE_URL)),
    adapter: createAuthAdapter(db),
    session: { strategy: "database" },
    providers: [
      GitHub({
        clientId: env.AUTH_GITHUB_ID,
        clientSecret: env.AUTH_GITHUB_SECRET,
        // Minimum scope: read:user only. The provider default also asks for
        // user:email and falls back to /user/emails, which fails under this
        // scope, so override both the scope and the userinfo endpoint.
        authorization: { params: { scope: "read:user" } },
        // A string replaces the provider's default userinfo handler object
        // (deep-merge would keep the /user/emails fallback otherwise).
        userinfo: "https://api.github.com/user",
        profile(profile) {
          const identity = parseGitHubOAuthProfile(profile);
          const user: User & {
            githubId: string;
            login: string;
            avatarUrl: string | null;
          } = {
            id: identity.id,
            name: identity.name,
            email: identity.email,
            image: identity.avatarUrl,
            githubId: identity.id,
            login: identity.login,
            avatarUrl: identity.avatarUrl,
          };
          return user;
        },
      }),
    ],
    callbacks: {
      redirect({ url, baseUrl }) {
        // Reject open-redirect attempts (external origins, protocol-relative
        // and backslash URLs, non-http schemes) by falling back to baseUrl.
        return resolveAuthRedirect(url, baseUrl);
      },
      signIn({ user }) {
        const adapterUser = user as Partial<OsQuestAdapterUser>;
        if (adapterUser.bannedAt !== null && adapterUser.bannedAt !== undefined) {
          return false;
        }
        return true;
      },
      session({ session, user }) {
        const adapterUser = user as OsQuestAdapterUser;
        // The callback param type intersects the JWT string expiry with the
        // database Date expiry; at runtime database sessions carry a Date.
        const rawExpires: unknown = session.expires;
        const nextSession = {
          ...session,
          expires: rawExpires instanceof Date ? rawExpires.toISOString() : String(rawExpires),
          user: {
            id: adapterUser.id,
            githubId: adapterUser.githubId,
            login: adapterUser.login,
            role: adapterUser.role,
            name: adapterUser.name ?? adapterUser.login,
            email: adapterUser.email.length > 0 ? adapterUser.email : null,
            image: adapterUser.image ?? adapterUser.avatarUrl,
          },
        };
        return nextSession as Session;
      },
    },
    events: {
      async signIn({ user, account }) {
        // Welcome notification is created once per user on their next GitHub
        // login; signed-out visitors never reach this event and get no rows.
        if (account?.provider !== "github") return;
        const adapterUser = user as Partial<OsQuestAdapterUser>;
        const userId = adapterUser.id;
        if (typeof userId !== "string" || !UUID_PATTERN.test(userId)) return;
        try {
          await ensureWelcomeNotification(db, { userId, now: new Date() });
        } catch (error) {
          // Never fail login or log provider/profile data; only the error name.
          console.error(
            "[auth] welcome notification failed:",
            error instanceof Error ? error.name : "unknown",
          );
        }
      },
    },
  };
}
