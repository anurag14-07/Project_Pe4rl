import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  listUserClaims: vi.fn(),
  getUserTotals: vi.fn(),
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
  listUserClaims: mocks.listUserClaims,
  getUserTotals: mocks.getUserTotals,
}));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("@/components/AbandonClaimButton", () => ({
  AbandonClaimButton: ({ issueId, claimId }: { issueId: string; claimId: string }) =>
    createElement(
      "button",
      { type: "button", "data-testid": "abandon-claim", "data-issue": issueId },
      claimId,
    ),
}));
vi.mock("@/components/Pagination", () => ({
  Pagination: ({ path, nextCursor }: { path: string; nextCursor: string | null }) =>
    nextCursor === null
      ? null
      : createElement("a", { "data-testid": "next-page", "data-path": path }, nextCursor),
}));

import DashboardPage from "./page";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ISSUE_ID = "22222222-2222-4222-8222-222222222222";
const CLAIM_ID = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-19T12:00:00.000Z");

function claim(overrides: Record<string, unknown> = {}) {
  return {
    id: CLAIM_ID,
    status: "active",
    statusReason: null,
    ratingAtClaim: 72,
    pointsAtClaim: 120,
    difficultyAtClaim: null,
    claimedAt: NOW,
    resolvedPrNodeId: null,
    resolvedPrUrl: null,
    resolvedPrNumber: null,
    issueId: ISSUE_ID,
    issueNumber: 42,
    issueTitle: "Fix the thing",
    issueState: "open",
    repoOwner: "octocat",
    repoName: "hello-world",
    repoFullName: "octocat/hello-world",
    issueUrl: "https://github.com/octocat/hello-world/issues/42",
    ...overrides,
  };
}

function clean(html: string): string {
  return html.replace(/<!-- -->/g, "");
}

async function renderPage(params: Record<string, string> = {}): Promise<string> {
  const element = await DashboardPage({ searchParams: Promise.resolve(params) });
  return clean(renderToString(element));
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
});

describe("DashboardPage", () => {
  it("shows a sign-in gate with a fixed /dashboard callback when signed out", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();
    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('name="callbackUrl"');
    expect(html).toContain('value="/dashboard"');
    expect(html).not.toContain('value="/claims"');
    expect(html).not.toContain("My claims");
    expect(mocks.listUserClaims).not.toHaveBeenCalled();
  });

  it("shows a banned gate without claims data", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "banned" });
    const html = await renderPage();
    expect(html).toContain("Claims are unavailable for this account.");
    expect(html).toContain("Sign out");
    expect(html).not.toContain("Abandon claim");
  });

  it("renders frozen claim values, PR links, reasons, ledger totals and /dashboard tabs", async () => {
    mocks.getClaimActor.mockResolvedValue({
      kind: "authenticated",
      actor: { id: USER_ID, login: "octocat", githubId: "583231" },
    });
    mocks.getUserTotals.mockResolvedValue({
      userId: USER_ID,
      allTimePoints: "1234",
      monthPoints: "120",
      eventCount: "3",
    });
    mocks.listUserClaims.mockResolvedValue({
      items: [
        claim(),
        claim({
          id: "44444444-4444-4444-8444-444444444444",
          status: "merged",
          ratingAtClaim: 81,
          pointsAtClaim: 200,
          difficultyAtClaim: "easy",
          resolvedPrUrl: "https://github.com/octocat/hello-world/pull/99",
          resolvedPrNumber: 99,
          issueTitle: "Merged issue",
        }),
        claim({
          id: "55555555-5555-4555-8555-555555555555",
          status: "rejected",
          statusReason: "merged_by_unknown",
          issueTitle: "Rejected issue",
        }),
      ],
      nextCursor: "next-cursor",
    });

    const html = await renderPage();

    expect(html).toContain("Signed in as octocat");
    expect(html).toContain("1,234");
    expect(html).toContain("Rating 72 · 120 EXP (frozen at claim)");
    expect(html).toContain("120 EXP (frozen at claim)");
    expect(html).toContain("Fix the thing");
    expect(html).toContain('href="https://github.com/octocat/hello-world/issues/42"');
    expect(html).toContain("PR #99");
    expect(html).toContain('href="https://github.com/octocat/hello-world/pull/99"');
    expect(html).toContain("The closing PR&#x27;s merger could not be verified.");
    expect(html).toContain("Difficulty: easy");
    // Abandon button only appears for active claims (1 of the 3 rendered).
    expect(html.match(/data-testid="abandon-claim"/g)?.length).toBe(1);
    expect(html).toContain('data-issue="22222222-2222-4222-8222-222222222222"');
    expect(html).toContain("next-cursor");
    expect(html).toContain('data-path="/dashboard"');
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain('href="/dashboard?status=active"');
    expect(html).not.toContain('href="/claims"');
  });

  it("passes a validated status filter to the query and shows claim errors", async () => {
    mocks.getClaimActor.mockResolvedValue({
      kind: "authenticated",
      actor: { id: USER_ID, login: "octocat", githubId: "583231" },
    });
    mocks.getUserTotals.mockResolvedValue({
      userId: USER_ID,
      allTimePoints: "0",
      monthPoints: "0",
      eventCount: "0",
    });
    mocks.listUserClaims.mockResolvedValue({ items: [], nextCursor: null });

    const html = await renderPage({ status: "merged", claim_error: "limit_reached" });
    expect(mocks.listUserClaims).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      status: "merged",
      limit: 20,
    });
    expect(html).toContain("You already hold the maximum of 5 active claims.");
    expect(html).toContain("You have no merged claims.");
    expect(html).not.toContain('data-testid="abandon-claim"');
  });

  it("ignores unknown status filters and falls back to the first page on a bad cursor", async () => {
    mocks.getClaimActor.mockResolvedValue({
      kind: "authenticated",
      actor: { id: USER_ID, login: "octocat", githubId: "583231" },
    });
    mocks.getUserTotals.mockResolvedValue({
      userId: USER_ID,
      allTimePoints: "0",
      monthPoints: "0",
      eventCount: "0",
    });
    const invalidCursor = new Error("bad cursor");
    invalidCursor.name = "InvalidCursorError";
    mocks.listUserClaims
      .mockRejectedValueOnce(invalidCursor)
      .mockResolvedValueOnce({ items: [], nextCursor: null });

    const html = await renderPage({ status: "bogus", cursor: "bad" });
    expect(mocks.listUserClaims).toHaveBeenNthCalledWith(1, expect.anything(), {
      userId: USER_ID,
      limit: 20,
      cursor: "bad",
    });
    expect(mocks.listUserClaims).toHaveBeenNthCalledWith(2, expect.anything(), {
      userId: USER_ID,
      limit: 20,
    });
    expect(html).toContain("That page link was invalid");
  });
});
