import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: vi.fn(),
  signOutOfOsQuest: vi.fn(),
}));

import type { RepoCardData } from "@/lib/data";
import type { Viewer } from "@/lib/viewer";
import { ExpChip } from "./ExpChip";
import { ExploreProjectsButton } from "./ExploreProjectsButton";
import { NetFieldStage } from "./NetFieldStage";
import { NotificationInbox, NotificationInboxPanelView } from "./NotificationInbox";
import { PaperBackground } from "./PaperBackground";
import { PaperFooter } from "./PaperFooter";
import { SiteHeader } from "./SiteHeader";

const VIEWER: Viewer = {
  id: "11111111-1111-4111-8111-111111111111",
  login: "octocat",
  avatarUrl: "https://avatars.githubusercontent.com/u/700001",
  expTotal: "1600",
  expTotalFormatted: "1,600",
  tierKey: "tier-radiant",
  tierName: "Radiant",
  isAdmin: false,
};

function repo(index: number, overrides: Partial<RepoCardData> = {}): RepoCardData {
  const name = `project-${index}`;
  return {
    id: `repo-${index}`,
    githubId: String(1000 + index),
    nodeId: `R_${index}`,
    owner: "acme",
    name,
    fullName: `acme/${name}`,
    description: `Description ${index}`,
    summary: `Curated summary ${index}`,
    primaryLanguage: "TypeScript",
    topics: ["cli", "tools"],
    licenseSpdx: "MIT",
    stars: 1200 - index,
    forks: 10,
    openIssuesCount: 5,
    pushedAt: "2026-12-20T12:00:00.000Z",
    githubCreatedAt: "2024-01-01T00:00:00.000Z",
    defaultBranch: "main",
    isArchived: false,
    isFork: false,
    status: "listed",
    listedAt: "2025-01-01T00:00:00.000Z",
    lastSyncedAt: "2026-12-20T12:00:00.000Z",
    trendingScore: "1.0",
    beginnerIssueCount: index % 2 === 0 ? 3 : 0,
    ...overrides,
  };
}

function clean(html: string): string {
  return html.replace(/<!-- -->/g, "");
}

describe("SiteHeader", () => {
  it("renders the real primary routes and GitHub login CTA for signed-out visitors", () => {
    const html = clean(renderToStaticMarkup(createElement(SiteHeader)));
    expect(html).toContain("Primary navigation");
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/projects"');
    expect(html).toContain('href="/my-repo"');
    expect(html).toContain('href="/about"');
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain("Dashboard");
    expect(html).not.toContain('href="/claims"');
    expect(html).not.toContain("My claims");
    expect(html).not.toContain("/login?callbackUrl=/dashboard");
    expect(html).toContain('href="/login"');
    expect(html).toContain("GitHub login");
    expect(html).toContain('aria-label="GitHub login"');
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain('href="/repos"');
    expect(html).not.toContain('href="/issues"');
    expect(html).not.toContain('href="/leaderboard"');
    expect(html).not.toContain('href="/points"');
    expect(html).not.toContain('style="');
  });

  it("shows the avatar inbox trigger for a signed-in viewer", () => {
    const html = clean(renderToStaticMarkup(createElement(SiteHeader, { viewer: VIEWER })));
    expect(html).toContain('aria-label="Open notifications for octocat"');
    expect(html).toContain('aria-haspopup="true"');
    expect(html).toContain('aria-controls="notification-inbox-panel"');
    expect(html).toContain("inbox-avatar-img");
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain('href="/u/octocat"');
    expect(html).not.toContain('href="/claims"');
    expect(html).not.toContain("/login?callbackUrl=/dashboard");
    expect(html).not.toContain('href="/login"');
    expect(html).not.toContain("GitHub login");
  });

  it("adds the Admin link only for verified admins", () => {
    const admin = clean(
      renderToStaticMarkup(createElement(SiteHeader, { viewer: { ...VIEWER, isAdmin: true } })),
    );
    expect(admin).toContain('href="/admin"');
    expect(admin).toContain("Admin");

    const member = clean(renderToStaticMarkup(createElement(SiteHeader, { viewer: VIEWER })));
    expect(member).not.toContain('href="/admin"');
  });

  it("keeps navigation visible and placeholders the account while the viewer streams", () => {
    const html = clean(renderToStaticMarkup(createElement(SiteHeader, { pending: true })));
    expect(html).toContain('href="/projects"');
    expect(html).toContain('href="/dashboard"');
    expect(html).not.toContain('href="/claims"');
    expect(html).toContain("site-nav-account-skeleton");
    expect(html).not.toContain('aria-label="GitHub login"');
    expect(html).not.toContain('aria-label="Open notifications');
  });
});

describe("PaperFooter", () => {
  it("links only to existing public routes with EXP naming", () => {
    const html = clean(renderToStaticMarkup(createElement(PaperFooter)));
    for (const href of [
      "/projects",
      "/issues",
      "/leaderboard",
      "/points",
      "/dashboard",
      "/how-points-work",
      "/my-repo",
      "/about",
      "/privacy",
      "/terms",
      "/login",
      "/settings/profile",
      "/settings/account",
      "/my/submissions",
    ]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).toContain("EXP history");
    expect(html).toContain("How EXP works");
    expect(html).toContain("My repo");
    expect(html).not.toContain('href="/claims"');
    expect(html).not.toContain('href="/repos"');
    expect(html).not.toContain('href="/submit"');
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain('style="');
  });

  it("adds the Admin panel link only for verified admins", () => {
    const html = renderToStaticMarkup(createElement(PaperFooter, { showAdminPanel: true }));
    expect(html).toContain('href="/admin"');
    expect(html).toContain("Admin panel");
  });

  it("can stream the admin shortcut through the adminLink slot", () => {
    const html = renderToStaticMarkup(
      createElement(PaperFooter, { adminLink: createElement("span", null, "streamed admin") }),
    );
    expect(html).toContain("streamed admin");
    expect(html).not.toContain('href="/admin"');
  });
});

describe("NetFieldStage", () => {
  it("renders a canvas stage with real repository card links and no inline styles", () => {
    const repos = Array.from({ length: 8 }, (_, index) => repo(index + 1));
    const html = clean(
      renderToStaticMarkup(
        createElement(NetFieldStage, { repos }, createElement("p", null, "Hero copy")),
      ),
    );
    expect(html).toContain('class="home-net"');
    expect(html).toContain('class="home-net-canvas"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('aria-label="Featured repositories"');
    expect(html).toContain("acme/project-1");
    expect(html).toContain("acme/project-6");
    expect(html).not.toContain("acme/project-7");
    expect(html).toContain('href="/repos/acme/project-1"');
    expect(html).toContain("Curated summary 1");
    expect(html).toContain("good first issues");
    expect(html).toContain("Hero copy");
    expect(html.match(/home-net-card-slot-\d/g)).toHaveLength(6);
    expect(html).not.toContain('style="');
  });
});

describe("PaperBackground", () => {
  it("renders a decorative background canvas without inline styles or scripts", () => {
    const html = clean(renderToStaticMarkup(createElement(PaperBackground)));
    expect(html).toContain('id="paper-bg-canvas"');
    expect(html).toContain('class="paper-bg-canvas"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('style="');
    expect(html).not.toContain("<script");
  });
});

describe("ExploreProjectsButton", () => {
  it("renders the exact Metallic Blue explore link to /projects without inline styles or scripts", () => {
    const html = clean(renderToStaticMarkup(createElement(ExploreProjectsButton)));
    expect(html).toContain('class="explore-metallic-btn"');
    expect(html).toContain('href="/projects"');
    expect(html).toContain('class="btn-label"');
    expect(html).toContain("Explore Projects");
    expect(html).toContain('class="btn-arrow"');
    expect(html).toContain('viewBox="0 0 24 24"');
    expect(html).toContain('d="M5 12h14"');
    expect(html).toContain('d="m13 5 7 7-7 7"');
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(html).not.toContain("<button");
    expect(html).not.toContain('style="');
    expect(html).not.toContain("<script");
  });
});

describe("ExpChip", () => {
  it("renders the EXP total, tier and a native progress bar", () => {
    const html = clean(renderToStaticMarkup(createElement(ExpChip, { viewer: VIEWER })));
    expect(html).toContain("1,600");
    expect(html).toContain("EXP");
    expect(html).toContain("Radiant");
    expect(html).toContain('class="exp-chip-emblem"');
    expect(html).toContain("<progress");
    expect(html).toContain('class="exp-chip-progress"');
    expect(html).toContain('max="100"');
    expect(html).toContain('value="60"');
    expect(html).toContain('aria-label="1,600 EXP — Radiant tier"');
    expect(html).not.toContain('style="');
  });
});

describe("NotificationInbox", () => {
  const NOTIFICATIONS = [
    {
      id: "22222222-2222-4222-8222-222222222222",
      kind: "points_awarded" as const,
      title: "EXP awarded",
      body: "+120 EXP for a merged PR.",
      href: "/points",
      createdAt: "2026-12-19T12:00:00.000Z",
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      kind: "decoration_unlocked" as const,
      title: "Decoration unlocked",
      body: "First Merge",
      href: null,
      createdAt: "2026-12-19T11:00:00.000Z",
    },
  ];

  it("renders the hidden panel with an empty state when opened", () => {
    const html = clean(
      renderToStaticMarkup(
        createElement(NotificationInboxPanelView, {
          open: false,
          viewer: { login: "octocat", avatarUrl: null },
          notifications: [],
          pending: false,
          onClose: vi.fn(),
          onRead: vi.fn(),
          onReadAll: vi.fn(),
        }),
      ),
    );
    expect(html).toContain('id="notification-inbox-panel"');
    expect(html).toContain('aria-label="Notifications"');
    expect(html).toContain(' hidden=""');
    expect(html).toContain("You’re all caught up");
    expect(html).toContain('href="/u/octocat"');
    expect(html).toContain("View profile");
    expect(html).toContain("Sign out");
    expect(html).not.toContain("Mark all as read");
  });

  it("lists notifications with read controls and safe internal links", () => {
    const html = clean(
      renderToStaticMarkup(
        createElement(NotificationInboxPanelView, {
          open: true,
          viewer: { login: "octo cat", avatarUrl: null },
          notifications: NOTIFICATIONS,
          pending: false,
          onClose: vi.fn(),
          onRead: vi.fn(),
          onReadAll: vi.fn(),
        }),
      ),
    );
    expect(html).not.toContain(' hidden=""');
    expect(html).toContain('data-kind="points_awarded"');
    expect(html).toContain("EXP awarded");
    expect(html).toContain("+120 EXP for a merged PR.");
    expect(html).toContain('href="/points"');
    expect(html).toContain('aria-label="Mark &quot;EXP awarded&quot; as read"');
    expect(html).toContain("Mark all as read");
    expect(html).toContain('href="/u/octo%20cat"');
    expect(html).not.toContain("style=");
  });

  it("renders the trigger button with an accessible label", () => {
    const html = clean(
      renderToStaticMarkup(
        createElement(NotificationInbox, {
          viewer: { login: "octocat", avatarUrl: null },
        }),
      ),
    );
    expect(html).toContain("inbox-trigger");
    expect(html).toContain('aria-label="Open notifications for octocat"');
    expect(html).toContain("inbox-avatar-fallback");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("inbox-unread-dot");
  });
});
