import type { NextAuthConfig } from "next-auth";
import { describe, expect, it, vi } from "vitest";
import {
  createAuthConfig,
  createSafeAuthLogger,
  createStrictAuthCookies,
  parseGitHubOAuthProfile,
} from "./auth-config";

const ENV = {
  AUTH_SECRET: "test-auth-secret-at-least-32-characters-long",
  AUTH_GITHUB_ID: "github-client-id",
  AUTH_GITHUB_SECRET: "github-client-secret",
  SITE_URL: "https://osquest.example",
};

const db = {} as never;

interface GitHubProviderOptions {
  readonly id: string;
  readonly name: string;
  readonly options?: {
    readonly clientId?: string;
    readonly clientSecret?: string;
    readonly authorization?: { readonly params?: { readonly scope?: string } };
    readonly userinfo?: unknown;
    readonly profile?: (profile: unknown, tokens: unknown) => Record<string, unknown>;
  };
}

function firstProvider(config: NextAuthConfig): GitHubProviderOptions {
  const provider = config.providers[0] as unknown as GitHubProviderOptions;
  if (provider === undefined) throw new Error("missing provider");
  return provider;
}

describe("parseGitHubOAuthProfile", () => {
  it("normalizes a numeric GitHub ID to a decimal string and applies fallbacks", () => {
    expect(
      parseGitHubOAuthProfile({
        id: 583231,
        login: "octocat",
        name: null,
        avatar_url: "https://avatars.githubusercontent.com/u/583231",
        email: "",
        node_id: "MDQ6VXNlcjU4MzIzMQ==",
        followers: 10,
      }),
    ).toEqual({
      id: "583231",
      login: "octocat",
      name: "octocat",
      avatarUrl: "https://avatars.githubusercontent.com/u/583231",
      email: null,
    });
  });

  it("keeps string GitHub IDs (including beyond safe integers) as strings", () => {
    const large = "9007199254740993";
    expect(
      parseGitHubOAuthProfile({
        id: large,
        login: "octocat",
        name: "Octo Cat",
        email: "octocat@example.com",
        avatar_url: null,
      }),
    ).toEqual({
      id: large,
      login: "octocat",
      name: "Octo Cat",
      avatarUrl: null,
      email: "octocat@example.com",
    });
  });

  it("rejects untrusted or malformed profiles at the OAuth boundary", () => {
    expect(() => parseGitHubOAuthProfile({ login: "octocat" })).toThrow();
    expect(() => parseGitHubOAuthProfile({ id: 0, login: "octocat" })).toThrow();
    expect(() => parseGitHubOAuthProfile({ id: "0", login: "octocat" })).toThrow();
    expect(() => parseGitHubOAuthProfile({ id: -1, login: "octocat" })).toThrow();
    expect(() => parseGitHubOAuthProfile({ id: 583231, login: "-octocat" })).toThrow();
    expect(() => parseGitHubOAuthProfile({ id: 583231, login: "octo cat" })).toThrow();
    expect(() =>
      parseGitHubOAuthProfile({ id: "9223372036854775808", login: "octocat" }),
    ).toThrow();
    expect(() =>
      parseGitHubOAuthProfile({ id: 583231, login: "octocat", avatar_url: "javascript:alert(1)" }),
    ).toThrow();
    expect(() =>
      parseGitHubOAuthProfile({ id: 583231, login: "octocat", email: "not-an-email" }),
    ).toThrow();
  });
});

describe("createAuthConfig", () => {
  it("uses database sessions, the custom adapter and a minimal GitHub OAuth provider", () => {
    const config = createAuthConfig({ env: ENV, db });
    expect(config.secret).toBe(ENV.AUTH_SECRET);
    expect(config.trustHost).toBe(true);
    expect(config.debug).toBe(false);
    expect(config.adapter).toBeDefined();
    expect(config.session?.strategy).toBe("database");

    const provider = firstProvider(config);
    expect(provider.id).toBe("github");
    expect(provider.options?.clientId).toBe(ENV.AUTH_GITHUB_ID);
    expect(provider.options?.clientSecret).toBe(ENV.AUTH_GITHUB_SECRET);
    expect(provider.options?.authorization?.params?.scope).toBe("read:user");
    // Must stay a string override so Auth.js replaces the default userinfo
    // handler (which falls back to /user/emails) instead of deep-merging it.
    expect(provider.options?.userinfo).toBe("https://api.github.com/user");

    const profile = provider.options?.profile;
    expect(profile).toBeTypeOf("function");
    expect(profile?.({ id: 583231, login: "octocat" }, {})).toEqual({
      id: "583231",
      name: "octocat",
      email: null,
      image: null,
      githubId: "583231",
      login: "octocat",
      avatarUrl: null,
    });
  });

  it("sets explicit hardened Auth.js cookies with secure prefixes over HTTPS", () => {
    const config = createAuthConfig({ env: ENV, db });
    expect(config.cookies).toEqual(createStrictAuthCookies(true));
    expect(config.cookies?.sessionToken?.name).toBe("__Secure-authjs.session-token");
    expect(config.cookies?.csrfToken?.name).toBe("__Host-authjs.csrf-token");
    for (const cookie of Object.values(createStrictAuthCookies(true))) {
      expect(cookie.options).toMatchObject({
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: true,
      });
    }
    expect(createStrictAuthCookies(true).pkceCodeVerifier?.options?.maxAge).toBe(900);
    expect(createStrictAuthCookies(true).state?.options?.maxAge).toBe(900);
    expect(createStrictAuthCookies(true).webauthnChallenge?.options?.maxAge).toBe(900);
  });

  it("keeps unprefixed, non-Secure cookies for local HTTP development", () => {
    const cookies = createStrictAuthCookies(false);
    expect(cookies.sessionToken?.name).toBe("authjs.session-token");
    expect(cookies.csrfToken?.name).toBe("authjs.csrf-token");
    for (const cookie of Object.values(cookies)) {
      expect(cookie.options).toMatchObject({
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: false,
      });
    }
    const config = createAuthConfig({
      env: { ...ENV, SITE_URL: "http://localhost:3000" },
      db,
    });
    expect(config.cookies).toEqual(cookies);
  });

  it("signIn rejects banned adapter users and allows normal or non-adapter users", async () => {
    const config = createAuthConfig({ env: ENV, db });
    const signIn = config.callbacks?.signIn as (params: {
      user: Record<string, unknown>;
    }) => boolean | string | Promise<boolean | string>;

    expect(await signIn({ user: { id: "u1", bannedAt: null } })).toBe(true);
    expect(await signIn({ user: { id: "u1", bannedAt: undefined } })).toBe(true);
    expect(await signIn({ user: { id: "u1" } })).toBe(true);
    expect(await signIn({ user: { id: "u1", bannedAt: new Date() } })).toBe(false);
  });

  it("redirect callback rejects open-redirect attempts via callbackUrl", () => {
    const config = createAuthConfig({ env: ENV, db });
    const redirect = config.callbacks?.redirect as (params: {
      url: string;
      baseUrl: string;
    }) => string;
    const baseUrl = "https://osquest.example";

    expect(redirect({ url: "/api/claims/start?issue=abc", baseUrl })).toBe(
      "https://osquest.example/api/claims/start?issue=abc",
    );
    expect(redirect({ url: `${baseUrl}/claims?status=active`, baseUrl })).toBe(
      `${baseUrl}/claims?status=active`,
    );
    for (const attempt of [
      "https://evil.example/steal",
      "//evil.example/steal",
      "///evil.example/steal",
      "/\\evil.example",
      "\\evil.example",
      "/%2f%2fevil.example",
      "javascript:alert(1)",
      "https://osquest.example@evil.example/",
      "https://osquest.example.evil.example/",
    ]) {
      expect(redirect({ url: attempt, baseUrl }), attempt).toBe(baseUrl);
    }
  });

  it("session maps a fresh database user to the public session shape", () => {
    const config = createAuthConfig({ env: ENV, db });
    const sessionCallback = config.callbacks?.session as unknown as (params: {
      session: Record<string, unknown>;
      user: Record<string, unknown>;
    }) => Record<string, unknown>;

    const expires = new Date("2027-01-01T12:30:00.000Z");
    const result = sessionCallback({
      session: {
        expires,
        user: { name: "stale", email: "stale@example.com", image: "stale" },
      },
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        githubId: "700001",
        login: "octocat",
        role: "admin",
        name: null,
        email: "",
        image: null,
        avatarUrl: "https://avatars.githubusercontent.com/u/700001",
      },
    });

    expect(result.expires).toBe("2027-01-01T12:30:00.000Z");
    expect(result.user).toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      githubId: "700001",
      login: "octocat",
      role: "admin",
      name: "octocat",
      email: null,
      image: "https://avatars.githubusercontent.com/u/700001",
    });

    const withEmail = sessionCallback({
      session: { expires },
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        githubId: "700001",
        login: "octocat",
        role: "user",
        name: "Octo Cat",
        email: "octocat@example.com",
        image: "https://example.com/avatar.png",
        avatarUrl: "https://avatars.githubusercontent.com/u/700001",
      },
    });
    expect(withEmail.user).toMatchObject({
      name: "Octo Cat",
      email: "octocat@example.com",
      image: "https://example.com/avatar.png",
    });
  });
});

describe("createSafeAuthLogger", () => {
  it("logs only warning codes and error names, never metadata or messages", () => {
    const warn = vi.fn();
    const error = vi.fn();
    const logger = createSafeAuthLogger({ warn, error });

    logger.warn?.("experimental-webauthn" as never);
    const authError = Object.assign(new Error("access_token=gho_secret"), {
      name: "CallbackRouteError",
    });
    logger.error?.(authError);
    logger.debug?.("callback result", {
      access_token: "gho_secret",
      profile: { email: "private@example.com" },
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[auth] warning: experimental-webauthn");
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith("[auth] error: CallbackRouteError");

    const logged = JSON.stringify([warn.mock.calls, error.mock.calls]);
    expect(logged).not.toContain("gho_secret");
    expect(logged).not.toContain("private@example.com");
    expect(logged).not.toContain("access_token=gho_secret");
  });
});
