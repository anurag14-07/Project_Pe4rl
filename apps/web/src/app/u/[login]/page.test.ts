import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  getPublicProfile: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({ getPublicProfile: mocks.getPublicProfile }));

import ProfilePage from "./page";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function decoration(overrides: Record<string, unknown> = {}) {
  return {
    key: "frame-kindled",
    name: "Kindled Frame",
    description: "Earned for a four-week merge streak.",
    rarity: "rare",
    kind: "frame",
    assetRef: "decorations/frame-kindled.svg",
    awardedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function profile(overrides: Record<string, unknown> = {}) {
  const today = new Date().toISOString().slice(0, 10);
  return {
    userId: USER_ID,
    login: "octocat",
    avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4",
    profilePublic: true,
    isOwner: false,
    totalPoints: "1250",
    monthPoints: "120",
    mergedPrCount: "7",
    streak: { current: 2, best: 4 },
    decorations: [
      decoration(),
      decoration({
        key: "badge-first-merge",
        name: "First Merge",
        description: "Merged your first issue.",
        rarity: "common",
        kind: "badge",
        assetRef: "decorations/first-merge.svg",
      }),
      decoration({
        key: "badge-five-merges",
        name: "Five Merges",
        description: "Merged five issues.",
        rarity: "common",
        kind: "badge",
        assetRef: "decorations/five-merges.svg",
      }),
    ],
    equippedFrameKey: "frame-kindled",
    equippedBadgeKeys: ["badge-first-merge"],
    mergedPrs: [
      {
        eventId: "33333333-3333-4333-8333-333333333333",
        repoFullName: "octocat/hello-world",
        prNumber: 42,
        prUrl: "https://github.com/octocat/hello-world/pull/42",
        points: 120,
        awardedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        eventId: "44444444-4444-4444-8444-444444444444",
        repoFullName: "octocat/suspicious",
        prNumber: 7,
        prUrl: "https://evil.example/octocat/suspicious/pull/7",
        points: 80,
        awardedAt: "2026-11-20T00:00:00.000Z",
      },
    ],
    activity: [{ day: today, count: 2 }],
    ...overrides,
  };
}

function clean(html: string): string {
  return html.replace(/<!-- -->/g, "");
}

async function renderPage(login = "octocat"): Promise<string> {
  const element = await ProfilePage({ params: Promise.resolve({ login }) });
  return clean(renderToString(element));
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.notFound.mockImplementation(() => {
    throw new Error("NEXT_NOT_FOUND");
  });
  mocks.getClaimActor.mockResolvedValue({ kind: "unauthenticated" });
  mocks.getPublicProfile.mockResolvedValue({ kind: "ok", profile: profile() });
});

describe("ProfilePage", () => {
  it("calls notFound for unknown or banned logins", async () => {
    mocks.getPublicProfile.mockResolvedValue({ kind: "not_found" });
    await expect(renderPage("ghost")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.notFound).toHaveBeenCalled();
  });

  it("calls notFound without querying for invalid login params", async () => {
    await expect(renderPage("   ")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.getPublicProfile).not.toHaveBeenCalled();
  });

  it("hides private profiles from non-owners", async () => {
    mocks.getPublicProfile.mockResolvedValue({ kind: "private" });
    const html = await renderPage("octocat");
    expect(html).toContain("This profile is private.");
    expect(html).not.toContain("Merged pull requests");
    expect(html).not.toContain("1,250");
    expect(html).not.toContain("/decorations/");
  });

  it("renders EXP, tier, equipped frame and badges, PRs and heatmap", async () => {
    const html = await renderPage();
    expect(mocks.getPublicProfile).toHaveBeenCalledWith(expect.anything(), {
      login: "octocat",
      now: expect.any(Date),
    });
    expect(html).toContain('data-equipped-frame="frame-kindled"');
    expect(html).toContain('src="/decorations/frame-kindled.svg"');
    expect(html).toContain("Radiant");
    expect(html).toContain("1,250");
    expect(html).toContain("Total EXP");
    expect(html).toContain("120 EXP");
    expect(html).toContain("append-only EXP ledger");
    expect(html).toContain("120");
    expect(html).toContain("2 weeks (best");
    expect(html).toContain("Kindled Frame");
    expect(html).toContain("Equipped frame");
    expect(html).toContain("Equipped badge");
    expect(html).toContain('href="https://github.com/octocat/hello-world/pull/42"');
    expect(html).toContain("octocat/hello-world #42");
    // Unsafe PR URLs are rendered as plain text, never as links.
    expect(html).not.toContain("https://evil.example");
    expect(html).toContain("octocat/suspicious #7");
    expect(html).toContain("2 merged PRs in the last 12 months");
    expect(html).toContain("activity-heatmap");
    expect(html).toContain('data-day="');
    // Calm public view: no owner-only links.
    expect(html).not.toContain('href="/points"');
    expect(html).not.toContain('href="/settings/profile"');
  });

  it("passes the signed-in viewer to the query and shows owner links", async () => {
    mocks.getClaimActor.mockResolvedValue({
      kind: "authenticated",
      actor: { id: USER_ID, login: "octocat", githubId: "583231" },
    });
    mocks.getPublicProfile.mockResolvedValue({
      kind: "ok",
      profile: profile({ isOwner: true, profilePublic: false }),
    });
    const html = await renderPage();
    expect(mocks.getPublicProfile).toHaveBeenCalledWith(expect.anything(), {
      login: "octocat",
      viewerUserId: USER_ID,
      now: expect.any(Date),
    });
    expect(html).toContain('href="/points"');
    expect(html).toContain('href="/settings/profile"');
    expect(html).toContain("Private profile");
    expect(html).toContain("Only you can see this page.");
  });

  it("shows an empty shelf and empty merged PR state", async () => {
    mocks.getPublicProfile.mockResolvedValue({
      kind: "ok",
      profile: profile({
        decorations: [],
        equippedFrameKey: null,
        equippedBadgeKeys: [],
        mergedPrs: [],
        activity: [],
        totalPoints: "0",
        monthPoints: "0",
        mergedPrCount: "0",
        streak: { current: 0, best: 0 },
      }),
    });
    const html = await renderPage();
    expect(html).toContain("No decorations unlocked yet.");
    expect(html).toContain("No merged pull requests recorded yet.");
    expect(html).toContain("Novice");
    expect(html).toContain("0 merged PRs in the last 12 months");
  });
});
