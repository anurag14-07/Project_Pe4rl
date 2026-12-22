import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCatalogPage: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/lib/data", () => ({ getCatalogPage: mocks.getCatalogPage }));

import type { RepoCardData } from "@/lib/data";
import { ProjectsResults, ProjectsSkeleton } from "./ProjectCatalog";

function repo(overrides: Partial<RepoCardData> = {}): RepoCardData {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    githubId: "583231",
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
    beginnerIssueCount: 3,
    pushedAt: "2026-12-18T00:00:00.000Z",
    githubCreatedAt: "2020-01-01T00:00:00.000Z",
    listedAt: "2026-01-01T00:00:00.000Z",
    lastSyncedAt: "2026-12-18T00:00:00.000Z",
    qualityGateStatus: "pass",
    ...overrides,
  } as RepoCardData;
}

beforeEach(() => {
  mocks.getCatalogPage.mockReset();
});

async function renderResults(params: Parameters<typeof ProjectsResults>[0]["params"]) {
  const tree = await ProjectsResults({ params });
  return renderToStaticMarkup(tree);
}

describe("ProjectsResults", () => {
  it("maps filters to the catalog query and renders repository cards", async () => {
    mocks.getCatalogPage.mockResolvedValue({
      items: [repo()],
      nextCursor: "next-cursor",
    });

    const html = await renderResults({
      q: "hello",
      language: "TypeScript",
      topic: "cli-tools",
      license: "MIT",
      minStars: 250,
      beginner: true,
      pushedWithinDays: 90,
      sort: "stars",
      cursor: "current-cursor",
    });

    expect(mocks.getCatalogPage).toHaveBeenCalledWith({
      limit: 24,
      sort: "stars",
      search: "hello",
      language: "TypeScript",
      topic: "cli-tools",
      license: "MIT",
      minStars: 250,
      hasBeginnerIssues: true,
      pushedWithinDays: 90,
      cursor: "current-cursor",
    });
    expect(html).toContain("Showing 1 repository · more available");
    expect(html).toContain('href="/repos/octocat/hello-world"');
    expect(html).toContain("octocat/hello-world");
    expect(html).toContain("Great for newcomers");
    expect(html).toContain("1.2K");
    expect(html).toContain("3 starter");
    expect(html).toContain("MIT");
    expect(html).toContain("First page");
    expect(html).toContain("Next page");
    expect(html).toContain("cursor=next-cursor");
    expect(html).not.toContain("cursor=current-cursor");
    expect(html).not.toContain('style="');
  });

  it("renders a single repository without pagination when no cursor applies", async () => {
    mocks.getCatalogPage.mockResolvedValue({ items: [repo()], nextCursor: null });

    const html = await renderResults({ sort: "trending", beginner: false });

    expect(mocks.getCatalogPage).toHaveBeenCalledWith({ limit: 24, sort: "trending" });
    expect(html).toContain("Showing 1 repository");
    expect(html).not.toContain("more available");
    expect(html).not.toContain("First page");
    expect(html).not.toContain("Next page");
  });

  it("renders empty guidance and a reset link", async () => {
    mocks.getCatalogPage.mockResolvedValue({ items: [], nextCursor: null });

    const html = await renderResults({ q: "nothing", sort: "newest", beginner: false });

    expect(html).toContain("No projects match those filters");
    expect(html).toContain('href="/projects"');
    expect(html).toContain("Clear all filters");
  });

  it("retries once without the cursor when the cursor is invalid", async () => {
    const invalidCursor = Object.assign(new Error("bad cursor"), { name: "InvalidCursorError" });
    mocks.getCatalogPage
      .mockRejectedValueOnce(invalidCursor)
      .mockResolvedValueOnce({ items: [repo()], nextCursor: null });

    const html = await renderResults({
      q: "hello",
      sort: "stars",
      beginner: false,
      cursor: "broken",
    });

    expect(mocks.getCatalogPage).toHaveBeenCalledTimes(2);
    expect(mocks.getCatalogPage).toHaveBeenNthCalledWith(1, {
      limit: 24,
      sort: "stars",
      search: "hello",
      cursor: "broken",
    });
    expect(mocks.getCatalogPage).toHaveBeenNthCalledWith(2, {
      limit: 24,
      sort: "stars",
      search: "hello",
    });
    expect(html).toContain("octocat/hello-world");
  });

  it("rethrows non-cursor errors", async () => {
    mocks.getCatalogPage.mockRejectedValue(new Error("database down"));
    await expect(renderResults({ sort: "trending", beginner: false })).rejects.toThrow(
      "database down",
    );
    expect(mocks.getCatalogPage).toHaveBeenCalledTimes(1);
  });
});

describe("ProjectsSkeleton", () => {
  it("renders an accessible loading placeholder without inline styles", () => {
    const html = renderToStaticMarkup(createElement(ProjectsSkeleton));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Loading projects…");
    expect(html.split("project-skeleton-card")).toHaveLength(7);
    expect(html).not.toContain('style="');
  });
});
