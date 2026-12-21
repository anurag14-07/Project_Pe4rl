import { describe, expect, it } from "vitest";
import { languageColorClass } from "./format";
import {
  catalogHref,
  type ExplorerFilters,
  type ExplorerRepo,
  filterAndSortRepos,
  languageOptions,
  repoDetailHref,
} from "./repo-explorer";

function repo(overrides: Partial<ExplorerRepo> & { readonly name: string }): ExplorerRepo {
  return {
    fullName: `acme/${overrides.name}`,
    owner: "acme",
    description: null,
    summary: null,
    primaryLanguage: "TypeScript",
    topics: [],
    stars: 100,
    beginnerIssueCount: 0,
    pushedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
    name: overrides.name,
  };
}

const BASE_FILTERS: ExplorerFilters = {
  query: "",
  language: "All",
  beginnerOnly: false,
  sort: "stars",
};

describe("filterAndSortRepos", () => {
  const repos = [
    repo({
      name: "beta",
      description: "A tiny web framework",
      primaryLanguage: "Python",
      topics: ["good-first-issue"],
      stars: 50,
      beginnerIssueCount: 4,
      pushedAt: "2026-03-01T00:00:00.000Z",
    }),
    repo({
      name: "alpha",
      summary: "Curated summary mentioning widgets",
      primaryLanguage: "TypeScript",
      topics: ["cli"],
      stars: 500,
      beginnerIssueCount: 1,
      pushedAt: "2026-02-01T00:00:00.000Z",
    }),
    repo({
      name: "gamma",
      description: "Rust tools",
      primaryLanguage: "Rust",
      topics: [],
      stars: 250,
      beginnerIssueCount: 2,
      pushedAt: null,
    }),
  ];

  it("sorts by stars descending by default without mutating the input", () => {
    const original = [...repos];
    const result = filterAndSortRepos(repos, BASE_FILTERS);
    expect(result.map((item) => item.name)).toEqual(["alpha", "gamma", "beta"]);
    expect(repos).toEqual(original);
  });

  it("searches names, summaries, descriptions, languages and topics case-insensitively", () => {
    expect(filterAndSortRepos(repos, { ...BASE_FILTERS, query: "  WIDGETS " })).toHaveLength(1);
    expect(filterAndSortRepos(repos, { ...BASE_FILTERS, query: "widgets" })[0]?.name).toBe("alpha");
    expect(
      filterAndSortRepos(repos, { ...BASE_FILTERS, query: "rust" }).map((r) => r.name),
    ).toEqual(["gamma"]);
    expect(filterAndSortRepos(repos, { ...BASE_FILTERS, query: "good-first" })[0]?.name).toBe(
      "beta",
    );
  });

  it("filters by exact language and treats All as no language filter", () => {
    expect(
      filterAndSortRepos(repos, { ...BASE_FILTERS, language: "TypeScript" }).map((r) => r.name),
    ).toEqual(["alpha"]);
    expect(filterAndSortRepos(repos, { ...BASE_FILTERS, language: "All" })).toHaveLength(3);
    expect(filterAndSortRepos(repos, { ...BASE_FILTERS, language: "Go" })).toHaveLength(0);
  });

  it("keeps only repos with beginner issues when beginnerOnly is on", () => {
    const zero = repo({ name: "delta", stars: 999, beginnerIssueCount: 0 });
    const result = filterAndSortRepos([...repos, zero], { ...BASE_FILTERS, beginnerOnly: true });
    expect(result.map((item) => item.name)).toEqual(["alpha", "gamma", "beta"]);
  });

  it("sorts by beginner count then stars", () => {
    const result = filterAndSortRepos(repos, { ...BASE_FILTERS, sort: "beginner" });
    expect(result.map((item) => item.name)).toEqual(["beta", "gamma", "alpha"]);
  });

  it("sorts by most recently pushed with null activity last", () => {
    const result = filterAndSortRepos(repos, { ...BASE_FILTERS, sort: "recent" });
    expect(result.map((item) => item.name)).toEqual(["beta", "alpha", "gamma"]);
  });

  it("breaks equal push dates by stars", () => {
    const left = repo({ name: "left", stars: 10, pushedAt: "2026-01-01T00:00:00.000Z" });
    const right = repo({ name: "right", stars: 90, pushedAt: "2026-01-01T00:00:00.000Z" });
    const result = filterAndSortRepos([left, right], { ...BASE_FILTERS, sort: "recent" });
    expect(result.map((item) => item.name)).toEqual(["right", "left"]);
  });
});

describe("languageOptions", () => {
  it("returns the most common languages first, then alphabetical, max six", () => {
    const repos = [
      repo({ name: "a", primaryLanguage: "Rust" }),
      repo({ name: "b", primaryLanguage: "Go" }),
      repo({ name: "c", primaryLanguage: "Go" }),
      repo({ name: "d", primaryLanguage: null }),
      repo({ name: "e", primaryLanguage: "  " }),
      repo({ name: "f", primaryLanguage: "Python" }),
      repo({ name: "g", primaryLanguage: "Rust" }),
      repo({ name: "h", primaryLanguage: "Zig" }),
      repo({ name: "i", primaryLanguage: "C" }),
      repo({ name: "j", primaryLanguage: "Lua" }),
    ];
    expect(languageOptions(repos)).toEqual(["Go", "Rust", "C", "Lua", "Python", "Zig"]);
  });
});

describe("repoDetailHref", () => {
  it("builds the repo detail path and encodes segments", () => {
    expect(repoDetailHref("octocat/hello-world")).toBe("/repos/octocat/hello-world");
    expect(repoDetailHref("acme/a b")).toBe("/repos/acme/a%20b");
  });

  it("falls back to the catalog for malformed names", () => {
    expect(repoDetailHref("")).toBe("/repos");
    expect(repoDetailHref("acme")).toBe("/repos");
    expect(repoDetailHref("acme/")).toBe("/repos");
    expect(repoDetailHref("/repo")).toBe("/repos");
    expect(repoDetailHref("a/b/c")).toBe("/repos");
  });
});

describe("catalogHref", () => {
  it("makes the preview's default star sort explicit because the catalog defaults to trending", () => {
    expect(catalogHref(BASE_FILTERS)).toBe("/repos?sort=stars");
  });

  it("carries query, language, beginner flag and mapped sort", () => {
    expect(
      catalogHref({
        query: "  good issue ",
        language: "Rust",
        beginnerOnly: true,
        sort: "recent",
      }),
    ).toBe("/repos?q=good+issue&language=Rust&beginner=1&sort=newest");
    expect(catalogHref({ ...BASE_FILTERS, language: "Python" })).toBe(
      "/repos?language=Python&sort=stars",
    );
    // The catalog has no beginner-count sort; omit it so the catalog's own default applies.
    expect(catalogHref({ ...BASE_FILTERS, sort: "beginner" })).toBe("/repos");
  });
});

describe("languageColorClass", () => {
  it("maps known languages case-insensitively and falls back to lang-other", () => {
    expect(languageColorClass("TypeScript")).toBe("lang-typescript");
    expect(languageColorClass(" python ")).toBe("lang-python");
    expect(languageColorClass("C++")).toBe("lang-cpp");
    expect(languageColorClass("C#")).toBe("lang-csharp");
    expect(languageColorClass("unknown-lang")).toBe("lang-other");
    expect(languageColorClass(null)).toBe("lang-other");
  });
});
