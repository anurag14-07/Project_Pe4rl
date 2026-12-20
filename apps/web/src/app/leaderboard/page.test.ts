import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCachedLeaderboardLanguages: vi.fn(),
  getCachedLeaderboardPage: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@osquest/db", () => ({
  InvalidCursorError: class InvalidCursorError extends Error {},
}));
vi.mock("@/lib/gamification-data", () => ({
  getCachedLeaderboardLanguages: mocks.getCachedLeaderboardLanguages,
  getCachedLeaderboardPage: mocks.getCachedLeaderboardPage,
}));
vi.mock("@/components/JumpToMe", () => ({
  JumpToMe: (props: Record<string, unknown>) =>
    createElement("div", {
      "data-testid": "jump-to-me",
      "data-period": props.period,
      "data-month": props.month ?? "",
      "data-language": props.language ?? "",
    }),
}));
vi.mock("@/components/Pagination", () => ({
  Pagination: ({ path, nextCursor }: { path: string; nextCursor: string | null }) =>
    nextCursor === null
      ? null
      : createElement("a", { "data-testid": "next-page", href: path }, nextCursor),
}));

import LeaderboardPage from "./page";

const NOW = "2026-12-19T00:00:00.000Z";

function entry(overrides: Record<string, unknown> = {}) {
  return {
    userId: "11111111-1111-4111-8111-111111111111",
    login: "octocat",
    avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4",
    rank: "1",
    totalPoints: "1250",
    eventCount: "7",
    reachedAt: NOW,
    ...overrides,
  };
}

function languages() {
  return [
    { language: "TypeScript", userCount: "12" },
    { language: "Rust", userCount: "3" },
  ];
}

function clean(html: string): string {
  return html.replace(/<!-- -->/g, "");
}

async function renderPage(params: Record<string, string> = {}): Promise<string> {
  const element = await LeaderboardPage({ searchParams: Promise.resolve(params) });
  return clean(renderToString(element));
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getCachedLeaderboardLanguages.mockResolvedValue(languages());
  mocks.getCachedLeaderboardPage.mockResolvedValue({
    items: [
      entry(),
      entry({
        userId: "22222222-2222-4222-8222-222222222222",
        login: "hubot",
        rank: "2",
        totalPoints: "300",
        eventCount: "2",
        avatarUrl: null,
      }),
    ],
    nextCursor: "next-cursor",
  });
});

describe("LeaderboardPage", () => {
  it("renders the all-time board with ranked columns and cached data", async () => {
    const html = await renderPage();
    expect(mocks.getCachedLeaderboardPage).toHaveBeenCalledWith({ period: "all_time" });
    expect(html).toContain("Leaderboard");
    expect(html).toContain("#1");
    expect(html).toContain("1,250");
    expect(html).toContain("octocat");
    expect(html).toContain("hubot");
    expect(html).toContain("Radiant");
    expect(html).toContain("Kindled");
    expect(html).toContain('href="/u/octocat"');
    expect(html).toContain('src="https://avatars.githubusercontent.com/u/583231?v=4"');
    expect(html).toContain("avatar-fallback");
    expect(html).toContain('data-period="all_time"');
    expect(html).toContain('data-testid="next-page"');
    // All-time is the active tab.
    expect(html).toMatch(/aria-current="page"[^>]*>All-time</);
  });

  it("renders monthly board and passes month through", async () => {
    const html = await renderPage({ period: "monthly", month: "2026-12" });
    expect(mocks.getCachedLeaderboardPage).toHaveBeenCalledWith({
      period: "monthly",
      month: "2026-12",
    });
    expect(html).toContain("Showing 2026-12");
    expect(html).toContain('data-period="monthly"');
    expect(html).toContain('data-month="2026-12"');
  });

  it("drops month and cursor for invalid combinations through normalization", async () => {
    const html = await renderPage({ period: "monthly", month: "not-a-month", cursor: "opaque" });
    expect(mocks.getCachedLeaderboardPage).toHaveBeenCalledWith({
      period: "monthly",
      cursor: "opaque",
    });
    expect(html).not.toContain("Showing");
  });

  it("renders the language board and falls back to the first available language", async () => {
    const html = await renderPage({ period: "language" });
    expect(mocks.getCachedLeaderboardPage).toHaveBeenCalledWith({
      period: "language",
      language: "TypeScript",
    });
    expect(html).toContain("Primary language");
    expect(html).toContain("TypeScript (12)");
    expect(html).toContain('data-language="TypeScript"');
  });

  it("uses an explicitly requested language without requiring it to be in the list", async () => {
    await renderPage({ period: "language", language: "Rust" });
    expect(mocks.getCachedLeaderboardPage).toHaveBeenCalledWith({
      period: "language",
      language: "Rust",
    });
  });

  it("shows an empty language state when no languages exist", async () => {
    mocks.getCachedLeaderboardLanguages.mockResolvedValue([]);
    const html = await renderPage({ period: "language" });
    expect(mocks.getCachedLeaderboardPage).not.toHaveBeenCalled();
    expect(html).toContain("No language leaderboards are available yet.");
  });

  it("retries without the cursor and shows a notice for an invalid opaque cursor", async () => {
    const invalid = new Error("bad cursor");
    invalid.name = "InvalidCursorError";
    mocks.getCachedLeaderboardPage.mockRejectedValueOnce(invalid).mockResolvedValueOnce({
      items: [entry()],
      nextCursor: null,
    });
    const html = await renderPage({ cursor: "bogus" });
    expect(mocks.getCachedLeaderboardPage).toHaveBeenNthCalledWith(1, {
      period: "all_time",
      cursor: "bogus",
    });
    expect(mocks.getCachedLeaderboardPage).toHaveBeenNthCalledWith(2, { period: "all_time" });
    expect(html).toContain("That page link was no longer valid");
    expect(html).toContain("octocat");
    expect(html).not.toContain('data-testid="next-page"');
  });

  it("shows an empty board state when there are no ranked contributors", async () => {
    mocks.getCachedLeaderboardPage.mockResolvedValue({ items: [], nextCursor: null });
    const html = await renderPage();
    expect(html).toContain("No ranked contributors on this board yet.");
  });
});
