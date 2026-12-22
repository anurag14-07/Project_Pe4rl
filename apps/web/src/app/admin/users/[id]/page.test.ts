import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  getAdminUserDetail: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
}));

vi.mock("@/lib/admin-auth", () => ({ getAdminActor: mocks.getAdminActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({ getAdminUserDetail: mocks.getAdminUserDetail }));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("@/components/AdminUserSessionActions", () => ({
  AdminUserSessionActions: ({ login }: { login: string }) =>
    createElement("div", { "data-testid": "session-actions" }, `Session actions for ${login}`),
}));
vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/lib/site", () => ({ pageTitle: (page: string) => `${page} · MUGEN` }));

import AdminUserDetailPage, { metadata } from "./page";

const ADMIN_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const ACTOR = {
  kind: "admin" as const,
  actor: { id: ADMIN_ID, githubId: "700001", login: "curator" },
};

function detail(overrides: Record<string, unknown> = {}) {
  return {
    id: USER_ID,
    githubId: "583231",
    login: "octocat",
    role: "reviewer" as const,
    status: "active" as const,
    createdAt: new Date("2026-11-01T10:00:00.000Z"),
    updatedAt: new Date("2026-12-20T10:00:00.000Z"),
    bannedAt: null,
    deletedAt: null,
    abuseFlaggedAt: null,
    abuseFlagReason: null,
    activeSessionCount: 1,
    latestSessionExpiresAt: new Date("2027-01-05T10:00:00.000Z"),
    totalSessionCount: 2,
    accounts: [
      {
        provider: "github",
        providerAccountId: "583231",
        type: "oauth",
        scope: "read:user",
        createdAt: new Date("2026-11-01T10:00:00.000Z"),
        updatedAt: new Date("2026-12-01T10:00:00.000Z"),
      },
    ],
    sessions: [
      {
        createdAt: new Date("2026-12-20T10:00:00.000Z"),
        expires: new Date("2027-01-05T10:00:00.000Z"),
        updatedAt: new Date("2026-12-21T10:00:00.000Z"),
      },
      {
        createdAt: new Date("2026-10-01T10:00:00.000Z"),
        expires: new Date("2020-01-01T10:00:00.000Z"),
        updatedAt: new Date("2026-10-01T10:00:00.000Z"),
      },
    ],
    ...overrides,
  };
}

async function renderPage(id = USER_ID): Promise<string> {
  return renderToString(await AdminUserDetailPage({ params: Promise.resolve({ id }) })).replace(
    /<!-- -->/g,
    "",
  );
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
  mocks.getAdminUserDetail.mockResolvedValue(detail());
});

describe("AdminUserDetailPage", () => {
  it("is marked noindex", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("gates signed-out visitors without querying the account", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();

    expect(html).toContain("Sign in with GitHub");
    expect(mocks.getAdminUserDetail).not.toHaveBeenCalled();
  });

  it("denies non-admins without querying the account", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "forbidden" });
    const html = await renderPage();

    expect(html).toContain("cannot inspect member accounts");
    expect(mocks.getAdminUserDetail).not.toHaveBeenCalled();
  });

  it("shows an in-console not-found state for malformed or missing ids", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    const malformed = await renderPage("not-a-uuid");
    expect(malformed).toContain("Account not found");
    expect(mocks.getAdminUserDetail).not.toHaveBeenCalled();

    mocks.getAdminUserDetail.mockResolvedValue(null);
    const missing = await renderPage();
    expect(missing).toContain("Account not found");
    expect(missing).toContain('href="/admin/users"');
  });

  it("renders profile, provider and session metadata with the revocation action", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    const html = await renderPage();

    expect(mocks.getAdminUserDetail).toHaveBeenCalledWith(expect.anything(), { userId: USER_ID });
    expect(html).toContain("octocat");
    expect(html).toContain("583231");
    expect(html).toContain("reviewer");
    expect(html).toContain("github");
    expect(html).toContain("read:user");
    expect(html).toContain("Sessions");
    expect(html).toContain("active");
    expect(html).toContain("expired");
    expect(html).toContain("1 active / 2 stored");
    expect(html).toContain("Session actions for octocat");
    expect(html).toContain('href="/admin/messages?target=octocat"');
    expect(html).toContain('aria-current="page"');
    expect(html).not.toContain("sessionToken");
    expect(html).not.toContain("style=");
  });

  it("blocks self-revocation in the UI and explains the header sign-out", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    mocks.getAdminUserDetail.mockResolvedValue(
      detail({ id: ADMIN_ID, login: "curator", role: "admin" }),
    );

    const html = await renderPage(ADMIN_ID);

    expect(html).toContain("This is your own account");
    expect(html).not.toContain("Session actions for");
  });

  it("surfaces bans, deletions and abuse flags", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    mocks.getAdminUserDetail.mockResolvedValue(
      detail({
        status: "banned",
        bannedAt: new Date("2026-12-19T10:00:00.000Z"),
        deletedAt: new Date("2026-12-20T10:00:00.000Z"),
        abuseFlaggedAt: new Date("2026-12-18T10:00:00.000Z"),
        abuseFlagReason: "Automated claim spam",
      }),
    );

    const html = await renderPage();

    expect(html).toContain("Banned");
    expect(html).toContain("Deleted");
    expect(html).toContain("Automated claim spam");
  });
});
