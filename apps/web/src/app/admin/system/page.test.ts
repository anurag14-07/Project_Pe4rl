import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  listLatestJobRuns: vi.fn(),
  listFailedJobRuns: vi.fn(),
  listAbuseFlaggedUsers: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/lib/admin-auth", () => ({ getAdminActor: mocks.getAdminActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({
  listLatestJobRuns: mocks.listLatestJobRuns,
  listFailedJobRuns: mocks.listFailedJobRuns,
  listAbuseFlaggedUsers: mocks.listAbuseFlaggedUsers,
}));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("@/components/AdminSystemActions", () => ({
  BanUnbanButton: (props: { userId: string; login: string; banned: boolean }) =>
    createElement(
      "button",
      { "data-testid": "ban-unban", "data-banned": props.banned, type: "button" },
      `${props.banned ? "unban" : "ban"} ${props.login}`,
    ),
  RoleManagementForm: () => createElement("form", { "data-testid": "role-form" }),
}));

import AdminSystemPage from "./page";

const NOW = new Date("2026-12-19T12:00:00.000Z");
const ADMIN = {
  kind: "admin" as const,
  actor: { id: "11111111-1111-4111-8111-111111111111", githubId: "1", login: "curator" },
};

function run(overrides: Record<string, unknown> = {}) {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    name: "sync-repo",
    startedAt: NOW,
    finishedAt: new Date("2026-12-19T12:01:00.000Z"),
    status: "succeeded",
    stats: { itemsProcessed: 3, errors: [] },
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

async function renderPage(): Promise<string> {
  return renderToString(await AdminSystemPage()).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
  mocks.listLatestJobRuns.mockResolvedValue([]);
  mocks.listFailedJobRuns.mockResolvedValue([]);
  mocks.listAbuseFlaggedUsers.mockResolvedValue([]);
});

describe("AdminSystemPage", () => {
  it("shows a sign-in gate and queries nothing when unauthenticated", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();
    expect(html).toContain("Sign in with GitHub");
    expect(mocks.listLatestJobRuns).not.toHaveBeenCalled();
    expect(mocks.listFailedJobRuns).not.toHaveBeenCalled();
    expect(mocks.listAbuseFlaggedUsers).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("forbids reviewers and other non-admins without querying data", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "forbidden" });
    const html = await renderPage();
    expect(html).toContain("does not have system administration access");
    expect(html).toContain("Sign out");
    expect(mocks.listLatestJobRuns).not.toHaveBeenCalled();
    expect(mocks.listFailedJobRuns).not.toHaveBeenCalled();
    expect(mocks.listAbuseFlaggedUsers).not.toHaveBeenCalled();
  });

  it("renders empty states for an admin", async () => {
    mocks.getAdminActor.mockResolvedValue(ADMIN);
    const html = await renderPage();
    expect(html).toContain("Signed in as curator");
    expect(html).toContain("No job runs recorded yet.");
    expect(html).toContain("No failed job runs recorded.");
    expect(html).toContain("No accounts have been flagged");
    expect(html).toContain("role-form");
    expect(mocks.listLatestJobRuns).toHaveBeenCalledWith(expect.anything(), { limit: 50 });
    expect(mocks.listFailedJobRuns).toHaveBeenCalledWith(expect.anything(), { limit: 50 });
    expect(mocks.listAbuseFlaggedUsers).toHaveBeenCalledWith(expect.anything(), { limit: 50 });
  });

  it("renders job, failure and abuse tables without trusting markup in stats", async () => {
    mocks.getAdminActor.mockResolvedValue(ADMIN);
    mocks.listLatestJobRuns.mockResolvedValue([
      run({ stats: { note: "<script>alert(1)</script>" } }),
    ]);
    mocks.listFailedJobRuns.mockResolvedValue([
      run({ status: "failed", stats: { errors: [{ message: "Rate limited" }] } }),
    ]);
    mocks.listAbuseFlaggedUsers.mockResolvedValue([
      {
        id: "33333333-3333-4333-8333-333333333333",
        githubId: "999",
        login: "suspicious",
        role: "user",
        bannedAt: null,
        abuseFlaggedAt: NOW,
        abuseFlagReason: "reciprocal_merges",
      },
      {
        id: "44444444-4444-4444-8444-444444444444",
        githubId: "1000",
        login: "banned-user",
        role: "reviewer",
        bannedAt: NOW,
        abuseFlaggedAt: NOW,
        abuseFlagReason: "burst_farming",
      },
    ]);
    const html = await renderPage();
    expect(html).toContain("sync-repo");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("Rate limited");
    expect(html).toContain("suspicious");
    expect(html).toContain("reciprocal_merges");
    expect(html).toContain("ban suspicious");
    expect(html).toContain("unban banned-user");
    expect(html).toContain('data-banned="true"');
    expect(html).toContain("banned Dec 19, 2026");
  });
});
