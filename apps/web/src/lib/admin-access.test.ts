import { describe, expect, it } from "vitest";
import { type AdminAccessUser, evaluateAdminAccess, sessionUserId } from "./admin-access";

const USER_UUID = "11111111-1111-4111-8111-111111111111";

function user(overrides: Partial<AdminAccessUser> = {}): AdminAccessUser {
  return {
    id: USER_UUID,
    githubId: "700001",
    login: "octocat",
    role: "admin",
    bannedAt: null,
    ...overrides,
  };
}

describe("evaluateAdminAccess", () => {
  it("treats a missing user as unauthenticated", () => {
    expect(evaluateAdminAccess({ user: null, adminGithubIds: ["700001"] })).toEqual({
      kind: "unauthenticated",
    });
  });

  it("allows an allow-listed, non-banned admin and returns only the actor identity", () => {
    expect(evaluateAdminAccess({ user: user(), adminGithubIds: ["700001"] })).toEqual({
      kind: "admin",
      actor: { id: USER_UUID, githubId: "700001", login: "octocat" },
    });
  });

  it("forbids a banned admin even when allow-listed", () => {
    expect(
      evaluateAdminAccess({
        user: user({ bannedAt: new Date("2026-12-01T00:00:00.000Z") }),
        adminGithubIds: ["700001"],
      }),
    ).toEqual({ kind: "forbidden" });
  });

  it("requires the stored admin role even when the GitHub ID is allow-listed", () => {
    expect(
      evaluateAdminAccess({ user: user({ role: "user" }), adminGithubIds: ["700001"] }),
    ).toEqual({ kind: "forbidden" });
    expect(
      evaluateAdminAccess({ user: user({ role: "reviewer" }), adminGithubIds: ["700001"] }),
    ).toEqual({ kind: "forbidden" });
  });

  it("requires allow-list membership even when the stored role is admin", () => {
    expect(evaluateAdminAccess({ user: user(), adminGithubIds: ["700002"] })).toEqual({
      kind: "forbidden",
    });
    expect(evaluateAdminAccess({ user: user(), adminGithubIds: [] })).toEqual({
      kind: "forbidden",
    });
  });

  it("compares GitHub IDs as exact decimal strings, never numbers", () => {
    expect(
      evaluateAdminAccess({ user: user({ githubId: "700001" }), adminGithubIds: ["700001"] }),
    ).toMatchObject({ kind: "admin" });
    expect(
      evaluateAdminAccess({
        user: user({ githubId: "9007199254740993" }),
        adminGithubIds: ["9007199254740993"],
      }),
    ).toMatchObject({ kind: "admin" });
    expect(
      evaluateAdminAccess({
        user: user({ githubId: "9007199254740993" }),
        adminGithubIds: ["9007199254740992"],
      }),
    ).toEqual({ kind: "forbidden" });
  });
});

describe("sessionUserId", () => {
  it("extracts a well-formed UUID from a session", () => {
    expect(sessionUserId({ user: { id: USER_UUID } })).toBe(USER_UUID);
    expect(sessionUserId({ user: { id: USER_UUID.toUpperCase() } })).toBe(USER_UUID.toUpperCase());
  });

  it("fails closed on missing or malformed session shapes", () => {
    expect(sessionUserId(null)).toBeNull();
    expect(sessionUserId(undefined)).toBeNull();
    expect(sessionUserId("session")).toBeNull();
    expect(sessionUserId({})).toBeNull();
    expect(sessionUserId({ user: null })).toBeNull();
    expect(sessionUserId({ user: { id: 123 } })).toBeNull();
    expect(sessionUserId({ user: { id: "not-a-uuid" } })).toBeNull();
    expect(sessionUserId({ user: { id: `${USER_UUID}-extra` } })).toBeNull();
  });
});
