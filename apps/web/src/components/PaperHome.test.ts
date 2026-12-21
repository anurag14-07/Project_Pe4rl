import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));

import type { RepoCardData } from "@/lib/data";
import { OctocatStage, type StageIssue } from "./OctocatStage";
import { PaperFooter } from "./PaperFooter";
import { PaperHero } from "./PaperHero";
import { RepoExplorer } from "./RepoExplorer";
import { SiteHeader } from "./SiteHeader";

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

const ISSUES: readonly StageIssue[] = [
  {
    id: "issue-1",
    repoFullName: "acme/hello-world",
    number: 42,
    title: "Fix the thing",
    rating: 512,
    points: 120,
  },
  {
    id: "issue-2",
    repoFullName: "acme/other",
    number: 7,
    title: "Add docs",
    rating: 300,
    points: 60,
  },
];

describe("SiteHeader", () => {
  it("renders the real primary routes and GitHub login CTA", () => {
    const html = renderToStaticMarkup(createElement(SiteHeader));
    expect(html).toContain("Primary navigation");
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/repos"');
    expect(html).toContain('href="/issues"');
    expect(html).toContain('href="/leaderboard"');
    expect(html).toContain('href="/about"');
    expect(html).toContain('href="/login"');
    expect(html).toContain("GitHub login");
    expect(html).toContain('aria-label="GitHub login"');
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain('style="');
  });

  it("adds the Admin link only when enabled", () => {
    const html = renderToStaticMarkup(createElement(SiteHeader, { showAdminPanel: true }));
    expect(html).toContain('href="/admin"');
  });
});

describe("PaperFooter", () => {
  it("links only to existing public routes", () => {
    const html = renderToStaticMarkup(createElement(PaperFooter));
    for (const href of [
      "/repos",
      "/issues",
      "/leaderboard",
      "/points",
      "/claims",
      "/how-points-work",
      "/submit",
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
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain('style="');
  });

  it("adds the Admin panel link only for verified admins", () => {
    const html = renderToStaticMarkup(createElement(PaperFooter, { showAdminPanel: true }));
    expect(html).toContain('href="/admin"');
    expect(html).toContain("Admin panel");
  });
});

describe("PaperHero", () => {
  it("renders the headline, calls to action and decorative artwork without inline styles", () => {
    const html = renderToStaticMarkup(createElement(PaperHero));
    expect(html).toContain("Stop Searching");
    expect(html).toContain("Building");
    expect(html).toContain('href="/repos"');
    expect(html).toContain('href="/issues"');
    expect(html).toContain("Explore repositories");
    expect(html).toContain("Browse issues");
    expect(html).toContain("<h1");
    expect(html).not.toContain('style="');
  });
});

describe("OctocatStage", () => {
  it("renders the first real issue with rating, points and a working claim link", () => {
    const html = renderToStaticMarkup(createElement(OctocatStage, { issues: ISSUES }));
    expect(html).toContain("acme/hello-world · #42");
    expect(html).toContain("Fix the thing");
    expect(html).toContain("512 rating · 120 pts");
    expect(html).toContain('href="/api/claims/start?issue=issue-1"');
    expect(html).toContain('href="/repos/acme/hello-world"');
    expect(html).toContain('href="/issues"');
    expect(html).toContain('aria-label="Previous issue"');
    expect(html).toContain('aria-label="Next issue"');
    expect(html).toContain('aria-label="Animate the Octocat"');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('style="');
  });

  it("explains an empty catalog without inventing an issue", () => {
    const html = renderToStaticMarkup(createElement(OctocatStage, { issues: [] }));
    expect(html).toContain("No open issues are listed yet.");
    expect(html).toContain('href="/repos"');
    expect(html).not.toContain("/api/claims/start");
    expect(html).toContain('aria-label="Previous issue"');
    expect(html).toContain("disabled");
  });
});

describe("RepoExplorer", () => {
  it("renders the first nine repositories with filters, counts and catalog link", () => {
    const repos = Array.from({ length: 12 }, (_, index) => repo(index + 1));
    const html = renderToStaticMarkup(createElement(RepoExplorer, { repos }));
    expect(html).toContain("Showing 9 of 12 repositories");
    expect(html).toContain("acme/project-1");
    expect(html).toContain("acme/project-9");
    expect(html).not.toContain("acme/project-10");
    expect(html).toContain("Curated summary 1");
    expect(html).toContain("See more repositories (3)");
    expect(html).toContain('href="/repos/acme/project-1"');
    expect(html).toContain('href="/repos?sort=stars"');
    expect(html).toContain("<legend");
    expect(html).toContain("Filter by language");
    expect(html).toContain("Search repositories");
    expect(html).toContain("Good first issues");
    expect(html).toContain("Sort: Most stars");
    expect(html).toContain("lang-typescript");
    expect(html).toContain("1.2K");
    expect(html).not.toContain('style="');
  });

  it("hides the see-more control when every repo fits", () => {
    const html = renderToStaticMarkup(createElement(RepoExplorer, { repos: [repo(1), repo(2)] }));
    expect(html).toContain("Showing 2 of 2 repositories");
    expect(html).not.toContain("See more repositories");
  });
});
