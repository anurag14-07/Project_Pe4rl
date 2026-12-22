import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  listReviewQueue: vi.fn(),
  listRepoReviewAudit: vi.fn(),
  getLatestDiscoveryRequest: vi.fn(),
  createOrGetDiscoveryRequest: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
}));

vi.mock("@/lib/admin-auth", () => ({ getAdminActor: mocks.getAdminActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({
  InvalidCursorError: class InvalidCursorError extends Error {},
  listReviewQueue: mocks.listReviewQueue,
  listRepoReviewAudit: mocks.listRepoReviewAudit,
  getLatestDiscoveryRequest: mocks.getLatestDiscoveryRequest,
  createOrGetDiscoveryRequest: mocks.createOrGetDiscoveryRequest,
}));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("@/components/AdminReviewActions", () => ({
  AdminReviewActions: ({ repoName }: { repoName: string }) =>
    createElement("div", { "data-testid": "review-actions" }, `Actions for ${repoName}`),
}));
vi.mock("@/components/AdminFindRepos", () => ({
  AdminFindRepos: ({ initialRequest }: { initialRequest: { status: string } | null }) =>
    createElement(
      "div",
      { "data-testid": "find-repos", "data-status": initialRequest?.status ?? "none" },
      "Find repos controls",
    ),
}));
vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/lib/site", () => ({ pageTitle: (page: string) => `${page} · MUGEN` }));

import type { RepoReviewAuditEntry, RepoReviewRecord } from "@osquest/db";
import AdminPage, { metadata } from "./page";

const REPO_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR = {
  kind: "admin" as const,
  actor: { id: "22222222-2222-4222-8222-222222222222", githubId: "700001", login: "octocat" },
};

function repo(overrides: Partial<RepoReviewRecord> = {}): RepoReviewRecord {
  return {
    id: REPO_ID,
    githubId: "583231",
    nodeId: "R_1",
    owner: "octocat",
    name: "hello-world",
    fullName: "octocat/hello-world",
    description: "A friendly repo",
    summary: "Great for newcomers",
    primaryLanguage: "TypeScript",
    topics: ["good-first-issue", "typescript"],
    licenseSpdx: "MIT",
    stars: 1234,
    forks: 56,
    openIssuesCount: 7,
    pushedAt: new Date("2026-12-18T00:00:00.000Z"),
    githubCreatedAt: new Date("2020-01-01T00:00:00.000Z"),
    defaultBranch: "main",
    isArchived: false,
    isFork: false,
    status: "hidden",
    reviewState: "pending",
    approvedBy: null,
    approvedAt: null,
    reviewedBy: null,
    reviewedAt: null,
    reviewReason: null,
    reviewDeferredUntil: null,
    discoveryEvidence: {
      source: "github_search",
      stars: 1234,
      quality: { gate: "pass", checked: true },
    },
    qualityGateStatus: "pass",
    listedAt: null,
    lastSyncedAt: null,
    trendingScore: "0",
    createdAt: new Date("2026-12-18T00:00:00.000Z"),
    updatedAt: new Date("2026-12-18T00:00:00.000Z"),
    ...overrides,
  };
}

function auditEntry(overrides: Partial<RepoReviewAuditEntry> = {}): RepoReviewAuditEntry {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    actorId: "22222222-2222-4222-8222-222222222222",
    action: "repo.review_approved",
    target: REPO_ID,
    meta: {
      fullName: "octocat/hello-world",
      decision: "approved",
      reason: "solid project <script>alert(1)</script>",
      internalOnlyField: "do-not-render-this",
    },
    createdAt: new Date("2026-12-19T10:00:00.000Z"),
    ...overrides,
  };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.getLatestDiscoveryRequest.mockResolvedValue(null);
});

describe("AdminPage", () => {
  it("is marked noindex", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("renders a sign-in prompt without querying queue or audit data when unauthenticated", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = renderToString(await AdminPage({ searchParams: Promise.resolve({}) }));

    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain("Admin review");
    expect(html).not.toContain("Recent review audit");
    expect(mocks.listReviewQueue).not.toHaveBeenCalled();
    expect(mocks.listRepoReviewAudit).not.toHaveBeenCalled();
    expect(mocks.getLatestDiscoveryRequest).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("renders an access-denied notice and sign-out form without querying data when forbidden", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "forbidden" });
    const html = renderToString(await AdminPage({ searchParams: Promise.resolve({}) }));

    expect(html).toContain("does not have admin review access");
    expect(html).toContain("Sign out");
    expect(html).not.toContain("Recent review audit");
    expect(mocks.listReviewQueue).not.toHaveBeenCalled();
    expect(mocks.listRepoReviewAudit).not.toHaveBeenCalled();
    expect(mocks.getLatestDiscoveryRequest).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("renders the queue, evidence, review metadata and audit for admins", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    mocks.listReviewQueue.mockResolvedValue({
      items: [
        repo({
          reviewReason: "Waiting for contributor labels",
          reviewDeferredUntil: new Date("2026-12-21T10:00:00.000Z"),
          reviewedAt: new Date("2026-12-19T09:00:00.000Z"),
        }),
      ],
      nextCursor: "cursor-page-2",
    });
    mocks.listRepoReviewAudit.mockResolvedValue({
      items: [auditEntry()],
      nextCursor: null,
    });

    const html = renderToString(await AdminPage({ searchParams: Promise.resolve({}) })).replace(
      /<!-- -->/g,
      "",
    );

    expect(mocks.listReviewQueue).toHaveBeenCalledWith(expect.anything(), {
      reviewState: "pending",
      limit: 50,
    });
    expect(mocks.listRepoReviewAudit).toHaveBeenCalledWith(expect.anything(), { limit: 50 });
    expect(mocks.getLatestDiscoveryRequest).toHaveBeenCalledWith(expect.anything());
    expect(html).toContain("Find repos");
    expect(html).toContain("Find repos controls");
    expect(html).toContain('data-status="none"');
    expect(html).toContain("Signed in as octocat");
    expect(html).toContain("octocat/hello-world");
    expect(html).toContain('href="https://github.com/octocat/hello-world"');
    expect(html).toContain("Actions for octocat/hello-world");
    expect(html).toContain("Discovery evidence");
    expect(html).toContain("github_search");
    expect(html).toContain("status: hidden");
    expect(html).toContain("review: pending");
    expect(html).toContain("gate: pass");
    expect(html).toContain("Waiting for contributor labels");
    expect(html).toContain("Deferred until");
    expect(html).toContain("Recent review audit");
    expect(html).toContain("repo.review_approved");
    expect(html).toContain("solid project &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("do-not-render-this");
    expect(html).toContain('href="/admin/review"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("cursor-page-2");
  });

  it("parses state and falls back to the first page on an invalid cursor", async () => {
    const { InvalidCursorError } = await import("@osquest/db");
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    mocks.listReviewQueue
      .mockRejectedValueOnce(new InvalidCursorError("bad cursor"))
      .mockResolvedValueOnce({ items: [], nextCursor: null });
    mocks.listRepoReviewAudit.mockResolvedValue({ items: [], nextCursor: null });

    const html = renderToString(
      await AdminPage({
        searchParams: Promise.resolve({ state: "approved", cursor: "broken" }),
      }),
    );

    expect(mocks.listReviewQueue).toHaveBeenCalledTimes(2);
    expect(mocks.listReviewQueue).toHaveBeenNthCalledWith(1, expect.anything(), {
      reviewState: "approved",
      limit: 50,
      cursor: "broken",
    });
    expect(mocks.listReviewQueue).toHaveBeenNthCalledWith(2, expect.anything(), {
      reviewState: "approved",
      limit: 50,
    });
    expect(html).toContain("That page link was invalid");
    expect(html).toContain("No approved repositories yet.");
  });

  it("ignores unknown state values and oversized cursors", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    mocks.listReviewQueue.mockResolvedValue({ items: [], nextCursor: null });
    mocks.listRepoReviewAudit.mockResolvedValue({ items: [], nextCursor: null });

    await AdminPage({
      searchParams: Promise.resolve({ state: "deleted", cursor: "x".repeat(5000) }),
    });

    expect(mocks.listReviewQueue).toHaveBeenCalledWith(expect.anything(), {
      reviewState: "pending",
      limit: 50,
    });
  });

  it("renders completed discovery candidates for review and keeps them out of the pending queue", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    mocks.listReviewQueue.mockResolvedValue({ items: [], nextCursor: null });
    mocks.listRepoReviewAudit.mockResolvedValue({ items: [], nextCursor: null });
    mocks.getLatestDiscoveryRequest.mockResolvedValue({
      request: {
        id: "44444444-4444-4444-8444-444444444444",
        requestedBy: ACTOR.actor.id,
        status: "completed",
        requestedAt: new Date("2026-12-21T12:00:00.000Z"),
        startedAt: new Date("2026-12-21T12:01:00.000Z"),
        finishedAt: new Date("2026-12-21T12:02:00.000Z"),
        resultLimit: 50,
        stats: { stored: 1, candidatesFound: 2 },
        errorMessage: null,
        createdAt: new Date("2026-12-21T12:00:00.000Z"),
        updatedAt: new Date("2026-12-21T12:02:00.000Z"),
      },
      items: [
        {
          position: 1,
          createdAt: new Date("2026-12-21T12:02:00.000Z"),
          repo: repo({ fullName: "octocat/discovered-repo", status: "hidden" }),
        },
      ],
    });

    const html = renderToString(await AdminPage({ searchParams: Promise.resolve({}) })).replace(
      /<!-- -->/g,
      "",
    );

    expect(mocks.listReviewQueue).toHaveBeenCalledWith(expect.anything(), {
      reviewState: "pending",
      limit: 50,
      excludeDiscoveryRequestId: "44444444-4444-4444-8444-444444444444",
    });
    expect(html).toContain('data-status="completed"');
    expect(html).toContain('aria-label="Discovered repositories"');
    expect(html).toContain("octocat/discovered-repo");
    expect(html.split("Actions for octocat/discovered-repo")).toHaveLength(2);
    expect(html).toContain(
      "Showing all 1 candidate from the latest search — 1 pending · 0 approved · 0 dismissed.",
    );
    expect(html).toContain("No other pending repositories");
    expect(html).toContain(
      "The latest search candidates are listed in Find repos above. No other repositories are waiting for review.",
    );
    expect(html).not.toContain("No new repositories passed the quality gates");
    expect(html).not.toContain(ACTOR.actor.id);
  });

  it("summarizes the latest discovery batch by current review state", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    mocks.listReviewQueue.mockResolvedValue({ items: [], nextCursor: null });
    mocks.listRepoReviewAudit.mockResolvedValue({ items: [], nextCursor: null });
    mocks.getLatestDiscoveryRequest.mockResolvedValue({
      request: {
        id: "44444444-4444-4444-8444-444444444444",
        requestedBy: ACTOR.actor.id,
        status: "completed",
        requestedAt: new Date("2026-12-21T12:00:00.000Z"),
        startedAt: new Date("2026-12-21T12:01:00.000Z"),
        finishedAt: new Date("2026-12-21T12:02:00.000Z"),
        resultLimit: 50,
        stats: { stored: 3 },
        errorMessage: null,
        createdAt: new Date("2026-12-21T12:00:00.000Z"),
        updatedAt: new Date("2026-12-21T12:02:00.000Z"),
      },
      items: [
        {
          position: 1,
          createdAt: new Date("2026-12-21T12:02:00.000Z"),
          repo: repo({
            id: "55555555-5555-4555-8555-555555555551",
            fullName: "org/pending",
            reviewState: "pending",
          }),
        },
        {
          position: 2,
          createdAt: new Date("2026-12-21T12:02:00.000Z"),
          repo: repo({
            id: "55555555-5555-4555-8555-555555555552",
            fullName: "org/approved",
            reviewState: "approved",
            status: "listed",
          }),
        },
        {
          position: 3,
          createdAt: new Date("2026-12-21T12:02:00.000Z"),
          repo: repo({
            id: "55555555-5555-4555-8555-555555555553",
            fullName: "org/dismissed",
            reviewState: "dismissed",
          }),
        },
      ],
    });

    const html = renderToString(await AdminPage({ searchParams: Promise.resolve({}) })).replace(
      /<!-- -->/g,
      "",
    );

    expect(html).toContain(
      "Showing all 3 candidates from the latest search — 1 pending · 1 approved · 1 dismissed.",
    );
    expect(html).toContain("org/pending");
    expect(html).toContain("org/approved");
    expect(html).toContain("org/dismissed");
  });

  it("only excludes the latest discovery batch from the pending tab", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    const approvedRepo = repo({
      id: "66666666-6666-4666-8666-666666666666",
      fullName: "org/approved-row",
      reviewState: "approved",
      status: "listed",
    });
    mocks.listReviewQueue.mockResolvedValue({ items: [approvedRepo], nextCursor: null });
    mocks.listRepoReviewAudit.mockResolvedValue({ items: [], nextCursor: null });
    mocks.getLatestDiscoveryRequest.mockResolvedValue({
      request: {
        id: "44444444-4444-4444-8444-444444444444",
        requestedBy: ACTOR.actor.id,
        status: "completed",
        requestedAt: new Date("2026-12-21T12:00:00.000Z"),
        startedAt: new Date("2026-12-21T12:01:00.000Z"),
        finishedAt: new Date("2026-12-21T12:02:00.000Z"),
        resultLimit: 50,
        stats: { stored: 1 },
        errorMessage: null,
        createdAt: new Date("2026-12-21T12:00:00.000Z"),
        updatedAt: new Date("2026-12-21T12:02:00.000Z"),
      },
      items: [
        {
          position: 1,
          createdAt: new Date("2026-12-21T12:02:00.000Z"),
          repo: repo({ fullName: "org/discovered", reviewState: "approved", status: "listed" }),
        },
      ],
    });

    const html = renderToString(
      await AdminPage({ searchParams: Promise.resolve({ state: "approved" }) }),
    ).replace(/<!-- -->/g, "");

    expect(mocks.listReviewQueue).toHaveBeenCalledWith(expect.anything(), {
      reviewState: "approved",
      limit: 50,
    });
    expect(html).toContain("org/approved-row");
    expect(html).toContain("org/discovered");
  });

  it("explains an empty completed discovery search", async () => {
    mocks.getAdminActor.mockResolvedValue(ACTOR);
    mocks.listReviewQueue.mockResolvedValue({ items: [], nextCursor: null });
    mocks.listRepoReviewAudit.mockResolvedValue({ items: [], nextCursor: null });
    mocks.getLatestDiscoveryRequest.mockResolvedValue({
      request: {
        id: "44444444-4444-4444-8444-444444444444",
        requestedBy: ACTOR.actor.id,
        status: "completed",
        requestedAt: new Date("2026-12-21T12:00:00.000Z"),
        startedAt: new Date("2026-12-21T12:01:00.000Z"),
        finishedAt: new Date("2026-12-21T12:02:00.000Z"),
        resultLimit: 50,
        stats: { stored: 0, candidatesFound: 3, rejected: 3 },
        errorMessage: null,
        createdAt: new Date("2026-12-21T12:00:00.000Z"),
        updatedAt: new Date("2026-12-21T12:02:00.000Z"),
      },
      items: [],
    });

    const html = renderToString(await AdminPage({ searchParams: Promise.resolve({}) })).replace(
      /<!-- -->/g,
      "",
    );

    expect(html).toContain('data-status="completed"');
    expect(html).not.toContain('aria-label="Discovered repositories"');
    expect(html).toContain("No new repositories passed the quality gates and existing checks.");
  });
});
