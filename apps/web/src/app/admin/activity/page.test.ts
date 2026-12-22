import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  getSiteActivity: vi.fn(),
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
vi.mock("@osquest/db", () => ({ getSiteActivity: mocks.getSiteActivity }));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));

import AdminActivityPage from "./page";

const ADMIN = {
  kind: "admin" as const,
  actor: { id: "22222222-2222-4222-8222-222222222222", githubId: "1", login: "curator" },
};
const ACTIVITY = {
  range: "daily" as const,
  activeNow: 2,
  uniqueVisitors: 10,
  returningVisitors: 3,
  pageViews: 42,
  series: [
    { startsAt: "2026-12-21T10:00:00Z", pageViews: 6, uniqueVisitors: 2 },
    { startsAt: "2026-12-21T11:00:00Z", pageViews: 8, uniqueVisitors: 3 },
  ],
  generatedAt: "2026-12-21T12:00:00.000Z",
};

async function renderPage(): Promise<string> {
  return renderToString(await AdminActivityPage()).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
  mocks.getSiteActivity.mockResolvedValue(ACTIVITY);
});

describe("AdminActivityPage", () => {
  it("gates signed-out visitors with a sign-in form returning to the page", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();
    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('value="/admin/activity"');
    expect(mocks.getSiteActivity).not.toHaveBeenCalled();
  });

  it("denies non-admins without querying activity", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "forbidden" });
    const html = await renderPage();
    expect(html).toContain("Site activity is limited");
    expect(mocks.getSiteActivity).not.toHaveBeenCalled();
  });

  it("renders the dashboard, activity nav item and initial metrics for an admin", async () => {
    mocks.getAdminActor.mockResolvedValue(ADMIN);
    const html = await renderPage();
    expect(mocks.getSiteActivity).toHaveBeenCalledWith({}, { range: "daily" });
    expect(html).toContain("Signed in as curator");
    expect(html).toContain('href="/admin/activity"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("activity-dashboard");
    expect(html).toContain("Active now");
    expect(html).toContain("Unique visitors");
    expect(html).toContain("Returning");
    expect(html).toContain("Page views");
    expect(html).toContain("Daily");
    expect(html).toContain("Weekly");
    expect(html).toContain("Monthly");
    expect(html).toContain("All-time");
    expect(html).not.toContain('style="');
  });
});
