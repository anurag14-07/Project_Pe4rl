import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  listUserSubmissions: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({
  InvalidCursorError: class InvalidCursorError extends Error {},
  listUserSubmissions: mocks.listUserSubmissions,
}));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("@/components/Pagination", () => ({
  Pagination: ({ nextCursor }: { nextCursor: string | null }) =>
    nextCursor === null ? null : createElement("a", { "data-testid": "next-page" }, nextCursor),
}));

import MySubmissionsPage from "./page";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-19T12:00:00.000Z");

function submission(overrides: Record<string, unknown> = {}) {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    submittedBy: USER_ID,
    repoUrl: "https://github.com/octocat/tool",
    owner: "octocat",
    name: "tool",
    fullName: "octocat/tool",
    pitch: "A detailed pitch about a welcoming repository for new contributors.",
    submitterIsOwner: null,
    submitterDeclaredMaintainer: true,
    status: "pending",
    checkState: "checked",
    facts: null,
    gates: [
      { gate: "license", passed: true, message: "No license file was found." },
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

async function renderPage(params: Record<string, string> = {}): Promise<string> {
  return renderToString(await MySubmissionsPage({ searchParams: Promise.resolve(params) })).replace(
    /<!-- -->/g,
    "",
  );
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
});

describe("MySubmissionsPage", () => {
  it("shows a sign-in gate and queries nothing when signed out", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();
    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('value="/my/submissions"');
    expect(mocks.listUserSubmissions).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("shows a banned gate without querying submissions", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "banned" });
    const html = await renderPage();
    expect(html).toContain("Submissions are unavailable for this account.");
    expect(html).toContain("Sign out");
    expect(mocks.listUserSubmissions).not.toHaveBeenCalled();
  });

  it("renders an empty state with a link to submit", async () => {
    mocks.getClaimActor.mockResolvedValue({
      kind: "authenticated",
      actor: { id: USER_ID, login: "octocat", githubId: "1" },
    });
    mocks.listUserSubmissions.mockResolvedValue({ items: [], nextCursor: null });
    const html = await renderPage();
    expect(html).toContain("No submissions yet");
    expect(html).toContain('href="/my-repo"');
    expect(mocks.listUserSubmissions).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      limit: 20,
    });
  });

  it("renders submission status, gates, pitch and pagination", async () => {
    mocks.getClaimActor.mockResolvedValue({
      kind: "authenticated",
      actor: { id: USER_ID, login: "octocat", githubId: "1" },
    });
    mocks.listUserSubmissions.mockResolvedValue({
      items: [submission()],
      nextCursor: "cursor-2",
    });
    const html = await renderPage({ cursor: "abc" });
    expect(mocks.listUserSubmissions).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      limit: 20,
      cursor: "abc",
    });
    expect(html).toContain("octocat/tool");
    expect(html).toContain("Pending");
    expect(html).toContain("Check: Checked");
    expect(html).toContain("Declared maintainer");
    expect(html).toContain("Fewer than 3 open issues");
    expect(html).toContain("A detailed pitch");
    expect(html).toContain("cursor-2");
  });

  it("falls back to the first page when the cursor is invalid", async () => {
    const { InvalidCursorError } = await import("@osquest/db");
    mocks.getClaimActor.mockResolvedValue({
      kind: "authenticated",
      actor: { id: USER_ID, login: "octocat", githubId: "1" },
    });
    mocks.listUserSubmissions
      .mockRejectedValueOnce(new InvalidCursorError("bad cursor"))
      .mockResolvedValueOnce({ items: [], nextCursor: null });
    const html = await renderPage({ cursor: "broken" });
    expect(mocks.listUserSubmissions).toHaveBeenCalledTimes(2);
    expect(html).toContain("That page link was invalid");
  });

  it("renders rejected and approved submission summary states", async () => {
    mocks.getClaimActor.mockResolvedValue({
      kind: "authenticated",
      actor: { id: USER_ID, login: "octocat", githubId: "1" },
    });
    mocks.listUserSubmissions.mockResolvedValue({
      items: [
        submission({
          id: "33333333-3333-4333-8333-333333333333",
          fullName: "octocat/other",
          repoUrl: "https://github.com/octocat/other",
          projectName: "Other Tool",
          wantedSupport: "Help reviewing starter issues.",
          status: "rejected",
          decisionMessage: "Not a fit yet — add contributor docs and resubmit.",
          rejectReason: "Not a fit yet — add contributor docs and resubmit.",
        }),
        submission({
          id: "44444444-4444-4444-8444-444444444444",
          fullName: "octocat/approved",
          repoUrl: "https://github.com/octocat/approved",
          status: "approved",
        }),
      ],
      nextCursor: null,
    });
    const html = await renderPage();
    expect(html).toContain("Other Tool");
    expect(html).toContain("Rejected by a curator.");
    expect(html).toContain("Message from the curator");
    expect(html).toContain("Not a fit yet — add contributor docs and resubmit.");
    expect(html).toContain("What you want from MUGEN");
    expect(html).toContain("Help reviewing starter issues.");
    expect(html).toContain("Description");
    expect(html).toContain("Approved and listed by a curator.");
    expect(html).not.toContain("Check: Checked");
  });

  it("shows the automatic check result separately from curator messages", async () => {
    mocks.getClaimActor.mockResolvedValue({
      kind: "authenticated",
      actor: { id: USER_ID, login: "octocat", githubId: "1" },
    });
    mocks.listUserSubmissions.mockResolvedValue({
      items: [
        submission({
          status: "auto_rejected",
          rejectReason: "No license file was found on the default branch.",
        }),
      ],
      nextCursor: null,
    });
    const html = await renderPage();
    expect(html).toContain("Automatic check result");
    expect(html).toContain("No license file was found on the default branch.");
    expect(html).toContain("Automatically rejected: No license file was found");
    expect(html).not.toContain("Message from the curator");
  });
});
