import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  getUserTotals: vi.fn(),
  listUserPointHistory: vi.fn(),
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
  getUserTotals: mocks.getUserTotals,
  listUserPointHistory: mocks.listUserPointHistory,
}));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("@/components/Pagination", () => ({
  Pagination: ({ path, nextCursor }: { path: string; nextCursor: string | null }) =>
    nextCursor === null
      ? null
      : createElement(
          "a",
          { "data-testid": "next-page", href: `${path}?cursor=${nextCursor}` },
          nextCursor,
        ),
}));

import PointsPage from "./page";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function totals(overrides: Record<string, unknown> = {}) {
  return {
    userId: USER_ID,
    allTimePoints: "1450",
    monthPoints: "320",
    eventCount: "4",
    ...overrides,
  };
}

function historyEntry(overrides: Record<string, unknown> = {}) {
  return {
    eventId: "33333333-3333-4333-8333-333333333333",
    points: 120,
    reason: "merged_pr",
    prNodeId: "PR_kwDOA",
    prUrl: "https://github.com/octocat/hello-world/pull/42",
    repoFullName: "octocat/hello-world",
    prNumber: 42,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function clean(html: string): string {
  return html.replace(/<!-- -->/g, "");
}

async function renderPage(params: Record<string, string> = {}): Promise<string> {
  const element = await PointsPage({ searchParams: Promise.resolve(params) });
  return clean(renderToString(element));
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
  mocks.getClaimActor.mockResolvedValue({
    kind: "authenticated",
    actor: { id: USER_ID, login: "octocat", githubId: "583231" },
  });
  mocks.getUserTotals.mockResolvedValue(totals());
  mocks.listUserPointHistory.mockResolvedValue({
    items: [historyEntry()],
    nextCursor: "next-cursor",
  });
});

describe("PointsPage", () => {
  it("shows a sign-in gate when signed out", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();
    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('name="callbackUrl"');
    expect(html).toContain('value="/points"');
    expect(mocks.listUserPointHistory).not.toHaveBeenCalled();
  });

  it("shows a banned gate with sign out", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "banned" });
    const html = await renderPage();
    expect(html).toContain("Points history is unavailable for this account.");
    expect(html).toContain("Sign out");
    expect(mocks.getUserTotals).not.toHaveBeenCalled();
  });

  it("renders exact totals, cap transparency, positive and negative ledger rows", async () => {
    mocks.listUserPointHistory.mockResolvedValue({
      items: [
        historyEntry(),
        historyEntry({
          eventId: "44444444-4444-4444-8444-444444444444",
          points: -120,
          reason: "revert",
          repoFullName: null,
          prNumber: null,
          prUrl: "https://evil.example/pull/42",
          createdAt: "2026-12-02T00:00:00.000Z",
        }),
        historyEntry({
          eventId: "55555555-5555-4555-8555-555555555555",
          points: 40,
          reason: "bonus",
          prUrl: "https://github.com/octocat/hello-world/pull/43",
          prNumber: 43,
        }),
      ],
      nextCursor: null,
    });
    const html = await renderPage();
    expect(mocks.getUserTotals).toHaveBeenCalledWith(expect.anything(), { userId: USER_ID });
    expect(mocks.listUserPointHistory).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      limit: 20,
    });
    expect(html).toContain("1,450");
    expect(html).toContain("320");
    expect(html).toContain("Monthly per-repository cap:");
    expect(html).toContain("1,200 points");
    expect(html).toContain("+120 pts");
    expect(html).toContain("-120 pts");
    expect(html).toContain("+40 pts");
    expect(html).toContain("Merged PR");
    expect(html).toContain("Reversal");
    expect(html).toContain("Bonus");
    expect(html).toContain('href="https://github.com/octocat/hello-world/pull/42"');
    expect(html).toContain("octocat/hello-world #42");
    // Disallowed PR URLs stay as plain text.
    expect(html).not.toContain("https://evil.example");
    expect(html).toContain("Pull request");
    expect(html).toContain("points-negative");
    expect(html).not.toContain('data-testid="next-page"');
  });

  it("passes the cursor and renders pagination", async () => {
    const html = await renderPage({ cursor: "opaque-cursor" });
    expect(mocks.listUserPointHistory).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      limit: 20,
      cursor: "opaque-cursor",
    });
    expect(html).toContain('data-testid="next-page"');
    expect(html).toContain("/points?cursor=next-cursor");
  });

  it("retries without cursor and shows a notice for invalid cursors", async () => {
    const invalid = new Error("bad");
    invalid.name = "InvalidCursorError";
    mocks.listUserPointHistory.mockRejectedValueOnce(invalid).mockResolvedValueOnce({
      items: [historyEntry()],
      nextCursor: null,
    });
    const html = await renderPage({ cursor: "bogus" });
    expect(mocks.listUserPointHistory).toHaveBeenNthCalledWith(2, expect.anything(), {
      userId: USER_ID,
      limit: 20,
    });
    expect(html).toContain("That history page link was no longer valid");
    expect(html).toContain("+120 pts");
  });

  it("drops oversized cursors at the URL boundary", async () => {
    await renderPage({ cursor: "x".repeat(4097) });
    expect(mocks.listUserPointHistory).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      limit: 20,
    });
  });

  it("shows an empty ledger state", async () => {
    mocks.listUserPointHistory.mockResolvedValue({ items: [], nextCursor: null });
    const html = await renderPage();
    expect(html).toContain("No point events yet.");
  });
});
