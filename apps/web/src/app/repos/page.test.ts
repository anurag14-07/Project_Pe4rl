import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  permanentRedirect: vi.fn(),
}));

vi.mock("next/navigation", () => ({ permanentRedirect: mocks.permanentRedirect }));

import ReposRedirectPage from "./page";

beforeEach(() => {
  mocks.permanentRedirect.mockReset();
});

describe("/repos redirect", () => {
  it("permanently redirects to the canonical Projects catalog", async () => {
    await ReposRedirectPage({ searchParams: Promise.resolve({}) });
    expect(mocks.permanentRedirect).toHaveBeenCalledWith("/projects");
  });

  it("preserves recognized filters and cursor while dropping unknown params", async () => {
    await ReposRedirectPage({
      searchParams: Promise.resolve({
        q: "cli",
        language: "TypeScript",
        topic: "cli-tools",
        license: "MIT",
        minStars: "100",
        beginner: "1",
        pushedWithinDays: "30",
        sort: "stars",
        cursor: "abc",
        difficulty: "easy",
        unknown: "x",
      }),
    });
    expect(mocks.permanentRedirect).toHaveBeenCalledWith(
      "/projects?q=cli&language=TypeScript&topic=cli-tools&license=MIT&minStars=100&beginner=1&pushedWithinDays=30&sort=stars&cursor=abc",
    );
  });

  it("drops invalid and default filter values", async () => {
    await ReposRedirectPage({
      searchParams: Promise.resolve({ sort: "bogus", minStars: "nope", beginner: "yes" }),
    });
    expect(mocks.permanentRedirect).toHaveBeenCalledWith("/projects");
  });
});
