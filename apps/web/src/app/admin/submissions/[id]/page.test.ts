import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getReviewerActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  getSubmissionForReview: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
}));

class NotFoundSignal extends Error {}
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFoundSignal("not found");
  },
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
  getSubmissionForReview: mocks.getSubmissionForReview,
}));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("@/components/AdminSubmissionReviewActions", () => ({
  AdminSubmissionReviewActions: (props: Record<string, unknown>) =>
    createElement(
      "div",
      { "data-testid": "submission-review-actions", "data-props": JSON.stringify(props) },
      `Actions for ${String(props.fullName)}`,
    ),
}));

import AdminSubmissionDetailPage from "./page";

const SUBMISSION_ID = "22222222-2222-4222-8222-222222222222";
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

function submission(overrides: Record<string, unknown> = {}) {
  return {
    id: SUBMISSION_ID,
    submittedBy: "33333333-3333-4333-8333-333333333333",
    submitterLogin: "octocat",
    repoUrl: "https://github.com/octocat/tool",
    owner: "octocat",
    name: "tool",
    fullName: "octocat/tool",
    pitch: "A detailed pitch about a welcoming repository for new contributors.",
    submitterIsOwner: null,
    submitterDeclaredMaintainer: true,
    status: "pending",
    checkState: "checked",
    facts: {
      githubId: "4242",
      nodeId: "R_1",
      fullName: "octocat/tool",
      description: "A useful tool",
      primaryLanguage: "TypeScript",
      topics: ["cli", "beginner"],
      licenseSpdx: "MIT",
      stars: 1234,
      forks: 56,
      openIssuesCount: 7,
      pushedAt: "2026-12-10T00:00:00.000Z",
      githubCreatedAt: "2024-01-01T00:00:00.000Z",
      defaultBranch: "main",
      isArchived: false,
      isFork: false,
      readmePresent: true,
      readmeExcerpt: "Helpful docs",
      fetchedAt: NOW.toISOString(),
    },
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
    curatedSummary: "Initial summary",
    difficultyHint: null,
    difficultyHintIssueCount: null,
    projectName: null,
    wantedSupport: null,
    decisionMessage: null,
    ...overrides,
  };
}

async function renderPage(id: string = SUBMISSION_ID): Promise<string> {
  return renderToString(
    await AdminSubmissionDetailPage({ params: Promise.resolve({ id }) }),
  ).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
});

describe("AdminSubmissionDetailPage", () => {
  it("shows gates for unauthenticated and forbidden visitors without querying", async () => {
    mocks.getReviewerActor.mockResolvedValueOnce({ kind: "unauthenticated" });
    const unauthenticated = await renderPage();
    expect(unauthenticated).toContain("Sign in with GitHub");
    expect(unauthenticated).toContain('value="/admin/submissions"');

    mocks.getReviewerActor.mockResolvedValueOnce({ kind: "forbidden" });
    const forbidden = await renderPage();
    expect(forbidden).toContain("does not have recommendation review access");
    expect(forbidden).toContain("Sign out");

    expect(mocks.getSubmissionForReview).not.toHaveBeenCalled();
  });

  it("calls notFound for malformed and missing submissions", async () => {
    mocks.getReviewerActor.mockResolvedValue(REVIEWER);
    await expect(renderPage("not-a-uuid")).rejects.toBeInstanceOf(NotFoundSignal);
    expect(mocks.getSubmissionForReview).not.toHaveBeenCalled();

    mocks.getReviewerActor.mockResolvedValue(REVIEWER);
    mocks.getSubmissionForReview.mockResolvedValue(null);
    await expect(renderPage()).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it("renders submitted details, advisory signals, GitHub link and review actions for pending recommendations", async () => {
    mocks.getReviewerActor.mockResolvedValue(REVIEWER);
    mocks.getSubmissionForReview.mockResolvedValue(
      submission({
        projectName: "Tool",
        wantedSupport: "Help reviewing starter issues and docs.",
      }),
    );
    const html = await renderPage();
    expect(mocks.getSubmissionForReview).toHaveBeenCalledWith(expect.anything(), {
      submissionId: SUBMISSION_ID,
    });
    expect(html).toContain("Signed in as rev (reviewer)");
    expect(html).toContain("<h1>Tool</h1>");
    expect(html).toContain("repository: octocat/tool");
    expect(html).toContain("← Back to recommendations");
    expect(html).toContain('href="https://github.com/octocat/tool"');
    expect(html).toContain("Submitted details");
    expect(html).toContain("Project name");
    expect(html).toContain("Tool");
    expect(html).toContain("Description");
    expect(html).toContain("A detailed pitch");
    expect(html).toContain("What you want from MUGEN");
    expect(html).toContain("Help reviewing starter issues and docs.");
    expect(html).toContain("A useful tool");
    expect(html).toContain("License: MIT");
    expect(html).toContain("Helpful docs");
    expect(html).toContain("Automated repository signals (advisory)");
    expect(html).toContain("advisory warning");
    expect(html).toContain("open_issues");
    expect(html).toContain("Fewer than 3 open issues");
    expect(html).toContain("submission-review-actions");
    expect(html).toContain("Actions for Tool");
    expect(html).toContain("&quot;initialSummary&quot;:&quot;Initial summary&quot;");
    expect(html).toContain('href="/admin/submissions"');
    expect(html).not.toContain("Recorded decision");
  });

  it("passes queued check state through to the review actions", async () => {
    mocks.getReviewerActor.mockResolvedValue(REVIEWER);
    mocks.getSubmissionForReview.mockResolvedValue(
      submission({
        checkState: "queued",
        facts: null,
        gates: [],
        checkedAt: null,
        curatedSummary: null,
      }),
    );
    const html = await renderPage();
    expect(html).toContain("facts have not been collected yet");
    expect(html).toContain("No automated repository signals are stored yet.");
    expect(html).toContain("&quot;checkState&quot;:&quot;queued&quot;");
  });

  it("renders the recorded decision instead of actions once reviewed", async () => {
    mocks.getReviewerActor.mockResolvedValue(REVIEWER);
    mocks.getSubmissionForReview.mockResolvedValue(
      submission({
        status: "approved",
        reviewedAt: NOW,
        decisionMessage: "Welcome aboard — listed and ready for contributors.",
        curatedSummary: "Curated copy",
        difficultyHint: "medium",
        difficultyHintIssueCount: 5,
      }),
    );
    const html = await renderPage();
    expect(html).toContain("Recorded decision");
    expect(html).toContain("Welcome aboard — listed and ready for contributors.");
    expect(html).toContain("Curated copy");
    expect(html).toContain("medium for first 5 issues");
    expect(html).not.toContain("submission-review-actions");
  });

  it("shows rejection reasons and check errors", async () => {
    mocks.getReviewerActor.mockResolvedValue(REVIEWER);
    mocks.getSubmissionForReview.mockResolvedValue(
      submission({
        status: "auto_rejected",
        rejectReason: "No license file was found on the default branch.",
        checkError: "GitHub timeout",
      }),
    );
    const html = await renderPage();
    expect(html).toContain("Check failed: GitHub timeout");
    expect(html).toContain("Auto-reject reason: No license file");
    expect(html).toContain("Auto-rejected");
    expect(html).not.toContain("submission-review-actions");
  });
});
