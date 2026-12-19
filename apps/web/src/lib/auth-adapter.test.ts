import type { Adapter, AdapterAccount, AdapterSession } from "next-auth/adapters";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  upsertGitHubUser: vi.fn(),
  getAuthUserById: vi.fn(),
  getAuthUserByEmail: vi.fn(),
  getAuthUserByAccount: vi.fn(),
  linkAccount: vi.fn(),
  createAuthSession: vi.fn(),
  getAuthSessionAndUser: vi.fn(),
  updateAuthSession: vi.fn(),
  deleteAuthSession: vi.fn(),
}));

vi.mock("@osquest/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@osquest/db")>();
  return { ...actual, ...mocks };
});

import type { AuthUserRecord } from "@osquest/db";
import { QueryInputError } from "@osquest/db";
import { createAuthAdapter } from "./auth-adapter";

const USER_UUID = "11111111-1111-4111-8111-111111111111";
const AVATAR = "https://avatars.githubusercontent.com/u/700001";

function record(overrides: Partial<AuthUserRecord> = {}): AuthUserRecord {
  return {
    id: USER_UUID,
    githubId: "700001",
    login: "octocat",
    avatarUrl: AVATAR,
    image: AVATAR,
    name: "Octo Cat",
    email: null,
    emailVerified: null,
    role: "user",
    bannedAt: null,
    ...overrides,
  };
}

const db = {} as never;
const expires = new Date("2027-01-01T00:00:00.000Z");

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

function makeAdapter(): Required<Adapter> {
  return createAuthAdapter(db) as Required<Adapter>;
}

describe("createAuthAdapter", () => {
  it("createUser validates the GitHub identity and upserts without token fields", async () => {
    mocks.upsertGitHubUser.mockResolvedValue(record());
    const adapter = makeAdapter();

    const created = await adapter.createUser({
      id: "oauth-supplied-id",
      email: "octocat@example.com",
      emailVerified: null,
      githubId: "700001",
      login: "octocat",
      avatarUrl: AVATAR,
      name: "Octo Cat",
      role: "user",
      bannedAt: null,
    } as never);

    expect(mocks.upsertGitHubUser).toHaveBeenCalledWith(db, {
      githubId: "700001",
      login: "octocat",
      avatarUrl: AVATAR,
      name: "Octo Cat",
    });
    expect(created).toMatchObject({
      id: USER_UUID,
      email: "",
      name: "Octo Cat",
      image: AVATAR,
      githubId: "700001",
      login: "octocat",
      avatarUrl: AVATAR,
      role: "user",
      bannedAt: null,
    });
  });

  it("createUser omits a null name and passes a null avatar when absent", async () => {
    mocks.upsertGitHubUser.mockResolvedValue(record({ name: null, avatarUrl: null, image: null }));
    const adapter = makeAdapter();

    await adapter.createUser({
      id: "x",
      email: "",
      emailVerified: null,
      githubId: "700001",
      login: "octocat",
      avatarUrl: null,
      name: null,
    } as never);

    expect(mocks.upsertGitHubUser).toHaveBeenCalledWith(db, {
      githubId: "700001",
      login: "octocat",
      avatarUrl: null,
    });
  });

  it("createUser rejects malformed GitHub identities before touching the database", async () => {
    const adapter = makeAdapter();
    await expect(
      adapter.createUser({
        id: "x",
        email: "",
        emailVerified: null,
        githubId: "../700001",
        login: "octocat",
      } as never),
    ).rejects.toBeInstanceOf(QueryInputError);
    await expect(
      adapter.createUser({
        id: "x",
        email: "",
        emailVerified: null,
        githubId: "700001",
        login: "-bad-login",
      } as never),
    ).rejects.toBeInstanceOf(QueryInputError);
    expect(mocks.upsertGitHubUser).not.toHaveBeenCalled();
  });

  it("createUser refuses to create a session for a banned GitHub account", async () => {
    mocks.upsertGitHubUser.mockResolvedValue(
      record({ bannedAt: new Date("2026-12-01T00:00:00.000Z") }),
    );
    const adapter = makeAdapter();

    await expect(
      adapter.createUser({
        id: "x",
        email: "",
        emailVerified: null,
        githubId: "700001",
        login: "octocat",
      } as never),
    ).rejects.toThrow("Account suspended");
  });

  it("getUser/getUserByEmail/getUserByAccount delegate and map nullable email placeholders", async () => {
    const adapter = makeAdapter();
    mocks.getAuthUserById.mockResolvedValue(record());
    mocks.getAuthUserByEmail.mockResolvedValue(
      record({ id: "22222222-2222-4222-8222-222222222222" }),
    );
    mocks.getAuthUserByAccount.mockResolvedValue(record({ email: "octocat@example.com" }));

    expect(await adapter.getUser(USER_UUID)).toMatchObject({ id: USER_UUID, email: "" });
    expect(mocks.getAuthUserById).toHaveBeenCalledWith(db, { userId: USER_UUID });

    expect(await adapter.getUserByEmail("octocat@example.com")).toMatchObject({
      id: "22222222-2222-4222-8222-222222222222",
      email: "",
    });
    expect(mocks.getAuthUserByEmail).toHaveBeenCalledWith(db, { email: "octocat@example.com" });

    expect(
      await adapter.getUserByAccount({ provider: "github", providerAccountId: "700001" }),
    ).toMatchObject({ id: USER_UUID, email: "octocat@example.com" });
    expect(mocks.getAuthUserByAccount).toHaveBeenCalledWith(db, {
      provider: "github",
      providerAccountId: "700001",
    });
  });

  it("returns null when a user or session lookup misses", async () => {
    const adapter = makeAdapter();
    mocks.getAuthUserById.mockResolvedValue(null);
    mocks.getAuthUserByEmail.mockResolvedValue(null);
    mocks.getAuthUserByAccount.mockResolvedValue(null);
    mocks.getAuthSessionAndUser.mockResolvedValue(null);

    expect(await adapter.getUser(USER_UUID)).toBeNull();
    expect(await adapter.getUserByEmail("none@example.com")).toBeNull();
    expect(
      await adapter.getUserByAccount({ provider: "github", providerAccountId: "1" }),
    ).toBeNull();
    expect(await adapter.getSessionAndUser("token")).toBeNull();
  });

  it("updateUser is a read-only echo and never mutates profile fields", async () => {
    const adapter = makeAdapter();
    mocks.getAuthUserById.mockResolvedValue(record());
    const echoed = await adapter.updateUser({
      id: USER_UUID,
      email: "",
      emailVerified: null,
      name: "Renamed On GitHub",
    } as never);
    expect(echoed).toMatchObject({ id: USER_UUID, name: "Octo Cat", login: "octocat" });
    expect(mocks.upsertGitHubUser).not.toHaveBeenCalled();

    mocks.getAuthUserById.mockResolvedValue(null);
    await expect(
      adapter.updateUser({ id: USER_UUID, email: "", emailVerified: null } as never),
    ).rejects.toThrow("User not found");
  });

  it("linkAccount stores only allowlisted columns and drops OAuth tokens", async () => {
    const adapter = makeAdapter();
    mocks.linkAccount.mockResolvedValue({
      provider: "github",
      providerAccountId: "700001",
      userId: USER_UUID,
      type: "oauth",
      scope: "read:user",
    });
    const account = {
      id: "account-row",
      userId: USER_UUID,
      type: "oauth",
      provider: "github",
      providerAccountId: "700001",
      access_token: "gho_secret_access_token",
      refresh_token: "ghr_secret_refresh_token",
      id_token: "secret_id_token",
      expires_at: 1_900_000_000,
      token_type: "bearer",
      scope: "read:user",
      session_state: "state",
    } as AdapterAccount;

    await adapter.linkAccount(account);

    expect(mocks.linkAccount).toHaveBeenCalledTimes(1);
    const [passedDb, passedInput] = mocks.linkAccount.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ];
    expect(passedDb).toBe(db);
    expect(passedInput).toEqual({
      provider: "github",
      providerAccountId: "700001",
      userId: USER_UUID,
      type: "oauth",
      scope: "read:user",
    });
    expect(Object.keys(passedInput).sort()).toEqual([
      "provider",
      "providerAccountId",
      "scope",
      "type",
      "userId",
    ]);
    expect(JSON.stringify(passedInput)).not.toMatch(/secret|token|expires/i);
  });

  it("linkAccount accepts a missing scope as null and refuses non-OAuth account types", async () => {
    const adapter = makeAdapter();
    mocks.linkAccount.mockResolvedValue({});
    await adapter.linkAccount({
      userId: USER_UUID,
      type: "oauth",
      provider: "github",
      providerAccountId: "700001",
    } as AdapterAccount);
    expect(mocks.linkAccount).toHaveBeenCalledWith(db, {
      provider: "github",
      providerAccountId: "700001",
      userId: USER_UUID,
      type: "oauth",
      scope: null,
    });

    mocks.linkAccount.mockClear();
    await expect(
      adapter.linkAccount({
        userId: USER_UUID,
        type: "email",
        provider: "github",
        providerAccountId: "700001",
      } as AdapterAccount),
    ).rejects.toBeInstanceOf(QueryInputError);
    expect(mocks.linkAccount).not.toHaveBeenCalled();
  });

  it("session methods delegate to the typed DB helpers", async () => {
    const adapter = makeAdapter();
    const session: AdapterSession = {
      sessionToken: "opaque-token",
      userId: USER_UUID,
      expires,
    };
    const stored = { ...session };

    mocks.createAuthSession.mockResolvedValue(stored);
    expect(await adapter.createSession(session)).toEqual(stored);
    expect(mocks.createAuthSession).toHaveBeenCalledWith(db, session);

    mocks.getAuthSessionAndUser.mockResolvedValue({ session: stored, user: record() });
    expect(await adapter.getSessionAndUser("opaque-token")).toEqual({
      session: stored,
      user: expect.objectContaining({ id: USER_UUID, email: "", githubId: "700001" }),
    });
    expect(mocks.getAuthSessionAndUser).toHaveBeenCalledWith(db, {
      sessionToken: "opaque-token",
    });

    mocks.updateAuthSession.mockResolvedValue(stored);
    expect(await adapter.updateSession(session)).toEqual(stored);
    expect(mocks.updateAuthSession).toHaveBeenCalledWith(db, {
      sessionToken: "opaque-token",
      expires,
    });

    const invalid = { ...session, expires: new Date("not-a-date") };
    expect(await adapter.updateSession(invalid)).toBeNull();

    mocks.deleteAuthSession.mockResolvedValue(stored);
    expect(await adapter.deleteSession("opaque-token")).toEqual(stored);
    expect(mocks.deleteAuthSession).toHaveBeenCalledWith(db, {
      sessionToken: "opaque-token",
    });
  });
});
