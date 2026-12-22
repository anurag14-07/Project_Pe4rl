import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  listAdminUsers: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
}));

vi.mock("@/lib/admin-auth", () => ({ getAdminActor: mocks.getAdminActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({
  InvalidCursorError: class InvalidCursorError extends Error {},
  listAdminUsers: mocks.listAdminUsers,
}));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/lib/site", () => ({ pageTitle: (page: string) => `${page} · MUGEN` }));

import AdminUsersPage, { metadata } from "./page";

const ADMIN_ID = "22222222-2222-4222-8222-222222222222";
const ACTOR = {
  kind: "admin" as const,
  actor: { id: ADMIN_ID, githubId: "700001", login: "curator" },
};

function user(overrides: Record<string, unknown> = {}) {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    githubId: "583231",
    login: "octocat",
    role: "user" as const,
    status: "active" as const,
    createdAt: new Date("2026-12-01T10:00:00.000Z"),
    updatedAt: new Date("2026-12-20T10:00:00.000Z"),
    bannedAt: null,
    deletedAt: null,
    abuseFlaggedAt: null,
    abuseFlagReason: null,
    activeSessionCount: 2,
    latestSessionExpiresAt: new Date("2027-01-05T10:00:00.000Z"),
    ...overrides,
  };
}

async function renderPage(searchParams: Record<string, string | string[]> = {}): Promise<string> {
  return renderToString(
    await AdminUsersPage({ searchParams: Promise.resolve(searchParams) }),
  ).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
  mocks.listAdminUsers.mockResolvedValue({ items: [], nextCursor: null });
});

describe("AdminUsersPage", () => {
  it("is marked noindex", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("gates signed-out visitors without querying accounts", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();

    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('value="/admin/users"');
    expect(mocks.listAdminUsers).not.toHaveBeenCalled();
  });

  it("denies non-admins without querying accounts", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "forbidden" });
    const html = await renderPage();

    expect(html).toContain("cannot inspect member accounts");
    expect(mocks.listAdminUsers).not.toHaveBeenCalled();
  });

  it("renders accounts, session counts, self marker and member actions", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    mocks.listAdminUsers.mockResolvedValue({
      items: [
        user({ id: ADMIN_ID, login: "curator", role: "admin", activeSessionCount: 1 }),
        user({ id: "44444444-4444-4444-8444-444444444444", login: "hubot", role: "reviewer" }),
        user({
          id: "55555555-5555-4555-8555-555555555555",
          login: "banned-user",
          status: "banned",
          bannedAt: new Date("2026-12-19T10:00:00.000Z"),
          activeSessionCount: 0,
          latestSessionExpiresAt: null,
        }),
      ],
      nextCursor: "next-cursor",
    });

    const html = await renderPage();

    expect(mocks.listAdminUsers).toHaveBeenCalledWith(expect.anything(), { limit: 24 });
    expect(html).toContain("Signed in as curator");
    expect(html).toContain("curator");
    expect(html).toContain("you");
    expect(html).toContain("hubot");
    expect(html).toContain("reviewer");
    expect(html).toContain("banned-user");
    expect(html).toContain("banned");
    expect(html).toContain("latest expires");
    expect(html).toContain("no active session");
    expect(html).toContain(`href="/admin/users/${ADMIN_ID}"`);
    expect(html).toContain('href="/admin/messages?target=curator"');
    expect(html).toContain('href="/admin/messages?target=hubot"');
    expect(html).toContain("next-cursor");
    expect(html).toContain('href="/admin/users"');
    expect(html).toContain('aria-current="page"');
    expect(html).not.toContain("style=");
  });

  it("passes a trimmed search and falls back to the first page on an invalid cursor", async () => {
    const { InvalidCursorError } = await import("@osquest/db");
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    mocks.listAdminUsers
      .mockRejectedValueOnce(new InvalidCursorError("bad cursor"))
      .mockResolvedValueOnce({ items: [], nextCursor: null });

    const html = await renderPage({ q: "  octo  ", cursor: "broken" });

    expect(mocks.listAdminUsers).toHaveBeenCalledTimes(2);
    expect(mocks.listAdminUsers).toHaveBeenNthCalledWith(1, expect.anything(), {
      limit: 24,
      q: "octo",
      cursor: "broken",
    });
    expect(mocks.listAdminUsers).toHaveBeenNthCalledWith(2, expect.anything(), {
      limit: 24,
      q: "octo",
    });
    expect(html).toContain("That page link was invalid");
    expect(html).toContain("Matches for “octo”");
    expect(html).toContain("No member login matches that search");
  });

  it("ignores oversized or repeated search params", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);

    await renderPage({ q: "x".repeat(500), cursor: ["first", "second"] });

    expect(mocks.listAdminUsers).toHaveBeenCalledWith(expect.anything(), {
      limit: 24,
      cursor: "first",
    });
  });
});
