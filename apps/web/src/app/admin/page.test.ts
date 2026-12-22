import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  getSiteActivity: vi.fn(),
  getReviewQueueCounts: vi.fn(),
  getSubmissionCounts: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
}));

vi.mock("@/lib/admin-auth", () => ({ getAdminActor: mocks.getAdminActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({
  getSiteActivity: mocks.getSiteActivity,
  getReviewQueueCounts: mocks.getReviewQueueCounts,
  getSubmissionCounts: mocks.getSubmissionCounts,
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

import AdminOverviewPage, { metadata } from "./page";

const ACTOR = {
  kind: "admin" as const,
  actor: { id: "22222222-2222-4222-8222-222222222222", githubId: "700001", login: "octocat" },
};

const ACTIVITY = {
  range: "daily" as const,
  activeNow: 7,
  uniqueVisitors: 1200,
  returningVisitors: 345,
  pageViews: 9876,
  series: [],
  generatedAt: "2026-12-22T12:00:00.000Z",
};

const REVIEWS = { pending: 12, approved: 48, dismissed: 9 };
const SUBMISSIONS = {
  pending: 5,
  approved: 21,
  rejected: 4,
  autoRejected: 2,
  total: 32,
};

async function renderPage(): Promise<string> {
  return renderToString(await AdminOverviewPage()).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
  mocks.getSiteActivity.mockResolvedValue(ACTIVITY);
  mocks.getReviewQueueCounts.mockResolvedValue(REVIEWS);
  mocks.getSubmissionCounts.mockResolvedValue(SUBMISSIONS);
});

describe("AdminOverviewPage", () => {
  it("is marked noindex", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("renders a sign-in prompt without querying data when unauthenticated", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();

    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain("Admin console");
    expect(html).toContain('value="/admin"');
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.getSiteActivity).not.toHaveBeenCalled();
    expect(mocks.getReviewQueueCounts).not.toHaveBeenCalled();
    expect(mocks.getSubmissionCounts).not.toHaveBeenCalled();
  });

  it("denies non-admins without querying data", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "forbidden" });
    const html = await renderPage();

    expect(html).toContain("does not have admin console access");
    expect(html).toContain("Sign out");
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.getSiteActivity).not.toHaveBeenCalled();
    expect(mocks.getReviewQueueCounts).not.toHaveBeenCalled();
    expect(mocks.getSubmissionCounts).not.toHaveBeenCalled();
  });

  it("renders real KPIs and links every console tool for an admin", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    const html = await renderPage();

    expect(mocks.getSiteActivity).toHaveBeenCalledWith(expect.anything(), { range: "daily" });
    expect(mocks.getReviewQueueCounts).toHaveBeenCalledWith(expect.anything());
    expect(mocks.getSubmissionCounts).toHaveBeenCalledWith(expect.anything());

    expect(html).toContain("Signed in as octocat");
    expect(html).toContain("Active now");
    expect(html).toContain("Visitors in the last 5 minutes");
    expect(html).toContain("Unique visitors");
    expect(html).toContain("1.2K");
    expect(html).toContain("Page views");
    expect(html).toContain("9.9K");
    expect(html).toContain("Open review work");
    expect(html).toContain("12 repos · 5 recommendations");
    expect(html).toContain("17");

    for (const href of [
      "/admin/review",
      "/admin/submissions",
      "/admin/users",
      "/admin/activity",
      "/admin/messages",
      "/admin/system",
    ]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).toContain("Member directory");
    expect(html).toContain("In-app messages");
    expect(html).toContain("Job health");
    expect(html).toContain("Review pipeline");
    expect(html).toContain("48");
    expect(html).toContain("345");
    expect(html).not.toContain("style=");
  });
});
