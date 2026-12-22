import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getReviewerActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  listSubmissionQueue: vi.fn(),
  getSubmissionCounts: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/lib/reviewer-auth", () => ({ getReviewerActor: mocks.getReviewerActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({
  InvalidCursorError: class InvalidCursorError extends Error {},
  listSubmissionQueue: mocks.listSubmissionQueue,
  getSubmissionCounts: mocks.getSubmissionCounts,
}));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("@/components/Pagination", () => ({
  Pagination: ({
    path,
    params,
    nextCursor,
  }: {
    path: string;
    params: Record<string, string | number | boolean | undefined>;
    nextCursor: string | null;
  }) =>
    nextCursor === null
      ? null
      : createElement(
          "a",
          { "data-testid": "next-page", "data-path": path, "data-params": JSON.stringify(params) },
          nextCursor,
        ),
}));

import AdminSubmissionsPage from "./page";

const NOW = new Date("2026-12-19T12:00:00.000Z");
const REVIEWER = {
  kind: "reviewer" as const,
  actor: {
    id: "11111111-1111-4111-8111-111111111111",
    githubId: "1",
    login: "rev",
    role: "reviewer" as const,
  },
};
const ADMIN = {
  kind: "reviewer" as const,
  actor: {
    id: "11111111-1111-4111-8111-111111111111",
    githubId: "1",
    login: "curator",
    role: "admin" as const,
  },
};

function submission(overrides: Record<string, unknown> = {}) {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    submittedBy: "33333333-3333-4333-8333-333333333333",
    submitterLogin: "octocat",
    repoUrl: "https://github.com/octocat/tool",
    owner: "octocat",
    name: "tool",
    fullName: "octocat/tool",
    pitch: "A detailed pitch about a welcoming repository for new contributors.",
    submitterIsOwner: null,
    submitterDeclaredMaintainer: false,
    status: "pending",
    checkState: "checked",
    facts: null,
    gates: [
      {
        gate: "license",
        passed: true,
        message: "No license file was found on the default branch.",
      },
      { gate: "open_issues", passed: false, message: "Fewer than 3 open issues (1 found)." },
    ],
    checkedAt: NOW,
    checkError: null,
    rejectReason: null,
    reviewedBy: null,
    createdAt: NOW,
    reviewedAt: null,
    curatedSummary: null,
    difficultyHint: null,
    difficultyHintIssueCount: null,
    projectName: null,
    wantedSupport: null,
    decisionMessage: null,
    ...overrides,
  };
}

function counts(overrides: Record<string, number> = {}) {
  return { pending: 2, approved: 1, rejected: 2, autoRejected: 1, total: 5, ...overrides };
}

async function renderPage(params: Record<string, string> = {}): Promise<string> {
  return renderToString(
    await AdminSubmissionsPage({ searchParams: Promise.resolve(params) }),
  ).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
  mocks.getSubmissionCounts.mockResolvedValue(counts());
  mocks.listSubmissionQueue.mockResolvedValue({ items: [], nextCursor: null });
});

describe("AdminSubmissionsPage", () => {
  it("shows a sign-in gate and queries nothing when unauthenticated", async () => {
    mocks.getReviewerActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();
    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('value="/admin/submissions"');
    expect(mocks.getSubmissionCounts).not.toHaveBeenCalled();
    expect(mocks.listSubmissionQueue).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("denies non-reviewers without querying data", async () => {
    mocks.getReviewerActor.mockResolvedValue({ kind: "forbidden" });
    const html = await renderPage();
    expect(html).toContain("does not have recommendation review access");
    expect(html).toContain("Sign out");
    expect(mocks.getSubmissionCounts).not.toHaveBeenCalled();
    expect(mocks.listSubmissionQueue).not.toHaveBeenCalled();
  });

  it("renders recommendation tabs, counts, cards with submitted details and pagination", async () => {
    mocks.getReviewerActor.mockResolvedValue(REVIEWER);
    mocks.listSubmissionQueue.mockResolvedValue({
      items: [
        submission({
          projectName: "Tool",
          wantedSupport: "Help reviewing starter issues and docs.",
        }),
      ],
      nextCursor: "cursor-2",
    });
    const html = await renderPage();
    expect(mocks.listSubmissionQueue).toHaveBeenCalledWith(expect.anything(), {
      status: "pending",
      limit: 50,
    });
    expect(html).toContain("Signed in as rev (reviewer)");
    expect(html).toContain("<h1>Recommendations</h1>");
    expect(html).toContain('href="/admin/submissions"');
    expect(html).toContain('href="/admin/submissions?status=approved"');
    expect(html).toContain('href="/admin/submissions?status=rejected"');
    expect(html).toContain("Submission status");
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("Tool");
    expect(html).toContain("octocat/tool");
    expect(html).toContain('href="https://github.com/octocat/tool"');
    expect(html).toContain("What you want from MUGEN");
    expect(html).toContain("Help reviewing starter issues and docs.");
    expect(html).toContain("Description");
    expect(html).toContain("A detailed pitch about a welcoming repository");
    expect(html).toContain("1/2 passed");
    expect(html).toContain("Advisory signals: open_issues");
    expect(html).toContain("1 of 2 rejected submissions were auto-rejected");
    expect(html).toContain('href="/admin/submissions/22222222-2222-4222-8222-222222222222"');
    expect(html).toContain("cursor-2");
    expect(html).not.toContain('href="/admin/system"');
    expect(html).not.toContain('href="/admin/messages"');
  });

  it("shows Messages and System links for admins and renders empty filtered queues", async () => {
    mocks.getReviewerActor.mockResolvedValue(ADMIN);
    mocks.listSubmissionQueue.mockResolvedValue({ items: [], nextCursor: null });
    mocks.getSubmissionCounts.mockResolvedValue(counts({ autoRejected: 0 }));
    const html = await renderPage({ status: "approved" });
    expect(mocks.listSubmissionQueue).toHaveBeenCalledWith(expect.anything(), {
      status: "approved",
      limit: 50,
    });
    expect(html).toContain('href="/admin/system"');
    expect(html).toContain('href="/admin/messages"');
    expect(html).toContain("No recommendations have been selected yet.");
    expect(html).not.toContain("auto-rejected");
  });

  it("supports the rejected tab and invalid cursor fallback", async () => {
    const { InvalidCursorError } = await import("@osquest/db");
    mocks.getReviewerActor.mockResolvedValue(REVIEWER);
    mocks.listSubmissionQueue
      .mockRejectedValueOnce(new InvalidCursorError("bad cursor"))
      .mockResolvedValueOnce({ items: [], nextCursor: null });
    const html = await renderPage({ status: "rejected", cursor: "broken" });
    expect(mocks.listSubmissionQueue).toHaveBeenCalledTimes(2);
    expect(mocks.listSubmissionQueue).toHaveBeenNthCalledWith(1, expect.anything(), {
      status: "rejected",
      limit: 50,
      cursor: "broken",
    });
    expect(html).toContain("That page link was invalid");
    expect(html).toContain("No recommendations have been rejected yet.");
  });

  it("falls back to pending for unknown status values and drops oversized cursors", async () => {
    mocks.getReviewerActor.mockResolvedValue(REVIEWER);
    await renderPage({ status: "deleted", cursor: "x".repeat(5000) });
    expect(mocks.listSubmissionQueue).toHaveBeenCalledWith(expect.anything(), {
      status: "pending",
      limit: 50,
    });
  });
});
