import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getFacets: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/lib/data", () => ({ getFacets: mocks.getFacets }));
vi.mock("@/components/ProjectCatalog", () => ({
  ProjectsSkeleton: () => createElement("div", { "data-testid": "projects-skeleton" }, "Loading"),
  ProjectsResults: ({ params }: { params: { sort: string; beginner: boolean } }) =>
    createElement("div", {
      "data-testid": "projects-results",
      "data-sort": params.sort,
      "data-beginner": String(params.beginner),
    }),
}));
vi.mock("@/lib/site", () => ({
  pageTitle: (page: string) => `${page} · MUGEN`,
  canonicalUrl: (path: string) => `https://mugen.example${path}`,
}));

import ProjectsPage, { metadata } from "./page";

const FACETS = {
  languages: ["Go", "TypeScript"],
  topics: ["cli-tools", "good-first-issue"],
  licenses: ["Apache-2.0", "MIT"],
};

beforeEach(() => {
  mocks.getFacets.mockReset();
  mocks.getFacets.mockResolvedValue(FACETS);
});

function render(html: string): string {
  return html.replace(/<!-- -->/g, "");
}

describe("ProjectsPage", () => {
  it("is the canonical catalog and is indexable", () => {
    expect(metadata.alternates?.canonical).toBe("https://mugen.example/projects");
    expect(metadata.robots).toBeUndefined();
  });

  it("renders search and filter controls from facets, plus the streamed fallback", async () => {
    const tree = await ProjectsPage({ searchParams: Promise.resolve({}) });
    const html = render(renderToString(tree));

    expect(mocks.getFacets).toHaveBeenCalledTimes(1);
    expect(html).toContain('action="/projects"');
    expect(html).toContain('name="q"');
    expect(html).toContain('placeholder="Name, description, summary, language, or topic…"');
    expect(html).toContain('<option value="TypeScript">TypeScript</option>');
    expect(html).toContain('<option value="cli-tools">cli-tools</option>');
    expect(html).toContain('<option value="MIT">MIT</option>');
    expect(html).toContain('name="minStars"');
    expect(html).toContain('name="pushedWithinDays"');
    expect(html).toContain('name="sort"');
    expect(html).toContain("Has beginner issues");
    expect(html).toContain('data-testid="projects-results"');
    expect(html).toContain('data-sort="trending"');
    expect(html).toContain('data-beginner="false"');
    expect(html).not.toContain("Active filters");
  });

  it("parses URL filters into the query controls and shows removable active chips", async () => {
    const tree = await ProjectsPage({
      searchParams: Promise.resolve({
        q: "cli",
        language: "TypeScript",
        topic: "good-first-issue",
        license: "MIT",
        minStars: "250",
        beginner: "1",
        pushedWithinDays: "90",
        sort: "stars",
      }),
    });
    const html = render(renderToString(tree));

    expect(html).toContain('value="cli"');
    expect(html).toContain("Active filters");
    expect(html).toContain("Search: “cli”");
    expect(html).toContain("Language: TypeScript");
    expect(html).toContain("Topic: #good-first-issue");
    expect(html).toContain("License: MIT");
    expect(html).toContain("Min stars: 250+ stars");
    expect(html).toContain("Active within: active within 90 days");
    expect(html).toContain("Beginner issues: Beginner issues");
    expect(html).toContain("Sort: sort: stars");
    // Removing one chip keeps the others.
    expect(html).toContain(
      'href="/projects?q=cli&amp;topic=good-first-issue&amp;license=MIT&amp;minStars=250&amp;beginner=1&amp;pushedWithinDays=90&amp;sort=stars"',
    );
    expect(html).toContain('href="/projects"');
  });

  it("drops invalid filter values back to safe defaults", async () => {
    const tree = await ProjectsPage({
      searchParams: Promise.resolve({ sort: "bogus", minStars: "abc", beginner: "yes" }),
    });
    const html = render(renderToString(tree));

    expect(html).toContain('data-sort="trending"');
    expect(html).toContain('data-beginner="false"');
    expect(html).not.toContain("Active filters");
  });
});
