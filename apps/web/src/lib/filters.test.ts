import { describe, expect, it } from "vitest";
import {
  buildQuery,
  parseIssuesExplorerParams,
  parseRepoCatalogParams,
  parseRepoIssuesParams,
  ratingRangeBounds,
  repoCatalogHref,
} from "./filters";

describe("repo catalog params", () => {
  it("defaults sort to trending and parses filters", () => {
    const params = parseRepoCatalogParams({
      language: "TypeScript",
      minStars: "100",
      beginner: "1",
      sort: "stars",
    });
    expect(params).toMatchObject({
      language: "TypeScript",
      minStars: 100,
      beginner: true,
      sort: "stars",
    });
  });

  it("invalid values fall back to defaults instead of throwing", () => {
    const params = parseRepoCatalogParams({ sort: "bogus", minStars: "abc", beginner: "yes" });
    expect(params.sort).toBe("trending");
    expect(params.minStars).toBeUndefined();
    expect(params.beginner).toBe(false);
  });
});

describe("rating band ranges", () => {
  it("maps each URL band to inclusive min/max bounds", () => {
    expect(ratingRangeBounds("500-700")).toEqual({ minRating: 500, maxRating: 700 });
    expect(ratingRangeBounds("701-1000")).toEqual({ minRating: 701, maxRating: 1000 });
    expect(ratingRangeBounds("1001-1300")).toEqual({ minRating: 1001, maxRating: 1300 });
    expect(ratingRangeBounds("1301-1600")).toEqual({ minRating: 1301, maxRating: 1600 });
    expect(ratingRangeBounds("1601-2000")).toEqual({ minRating: 1601, maxRating: 2000 });
    expect(ratingRangeBounds("2001-2500")).toEqual({ minRating: 2001, maxRating: 2500 });
    expect(ratingRangeBounds(undefined)).toEqual({});
  });
});

describe("issues explorer params", () => {
  it("parses rating band, language, label and sort", () => {
    expect(
      parseIssuesExplorerParams({
        rating: "1001-1300",
        language: "TypeScript",
        label: "bug",
        sort: "rating",
      }),
    ).toMatchObject({
      rating: "1001-1300",
      language: "TypeScript",
      label: "bug",
      sort: "rating",
    });
  });

  it("drops invalid legacy difficulty and rating values and defaults sort", () => {
    const params = parseIssuesExplorerParams({ difficulty: "easy", rating: "easy", sort: "bogus" });
    expect(params.rating).toBeUndefined();
    expect(params.sort).toBe("updated");
    expect("difficulty" in params).toBe(false);
  });
});

describe("repo issues params", () => {
  it("parses rating band and defaults sort to updated", () => {
    expect(parseRepoIssuesParams({ rating: "500-700" })).toMatchObject({
      rating: "500-700",
      sort: "updated",
    });
    expect(parseRepoIssuesParams({ sort: "discussed" }).sort).toBe("discussed");
    expect(parseRepoIssuesParams({ sort: "rating" }).sort).toBe("rating");
    expect(parseRepoIssuesParams({ rating: "easy", sort: "nope" })).toMatchObject({
      rating: undefined,
      sort: "updated",
    });
  });
});

describe("buildQuery", () => {
  it("serializes set params and cursor, skipping empties", () => {
    expect(buildQuery({ language: "Go", q: "", beginner: true }, "abc")).toBe(
      "?language=Go&beginner=1&cursor=abc",
    );
    expect(buildQuery({ language: undefined }, null)).toBe("");
  });
});

describe("repoCatalogHref", () => {
  it("builds a canonical Projects URL omitting empty and default params", () => {
    expect(repoCatalogHref(parseRepoCatalogParams({}))).toBe("/projects");
    expect(repoCatalogHref(parseRepoCatalogParams({ sort: "trending", beginner: "0" }))).toBe(
      "/projects",
    );
  });

  it("keeps every recognized filter and cursor, and encodes values", () => {
    const href = repoCatalogHref(
      parseRepoCatalogParams({
        q: "hello world",
        language: "TypeScript",
        topic: "cli-tools",
        license: "MIT",
        minStars: "250",
        beginner: "1",
        pushedWithinDays: "90",
        sort: "stars",
        cursor: "abc+/=",
        ignored: "drop-me",
      }),
    );
    expect(href).toBe(
      "/projects?q=hello+world&language=TypeScript&topic=cli-tools&license=MIT&minStars=250&beginner=1&pushedWithinDays=90&sort=stars&cursor=abc%2B%2F%3D",
    );
  });

  it("supports a custom base path", () => {
    expect(repoCatalogHref({ language: "Go" }, "/admin/repos")).toBe("/admin/repos?language=Go");
  });
});

describe("input handling: unicode and injection-like filters", () => {
  it("accepts unicode filter values and trims surrounding whitespace", () => {
    expect(
      parseRepoCatalogParams({
        language: "  Rust  ",
        q: " 日本語 🚀 café ",
        topic: "cli-tools",
        license: "MIT",
      }),
    ).toMatchObject({
      language: "Rust",
      q: "日本語 🚀 café",
      topic: "cli-tools",
      license: "MIT",
    });
    expect(
      parseIssuesExplorerParams({ label: "good first issue 🐛", language: "C#" }),
    ).toMatchObject({ label: "good first issue 🐛", language: "C#" });
  });

  it("drops unicode whitespace-only values back to undefined", () => {
    expect(
      parseRepoCatalogParams({ language: "\u00a0\u3000\t", q: "   ", minStars: "\u00a0100" }),
    ).toMatchObject({ language: undefined, q: undefined });
  });

  it("treats SQL/HTML metacharacters as inert literal filter text", () => {
    const injection = "x'); DROP TABLE users; --";
    const html = "<script>alert(1)</script>";
    const params = parseRepoCatalogParams({ q: injection, language: html });
    expect(params.q).toBe(injection);
    expect(params.language).toBe(html);
    // buildQuery percent-encodes metacharacters instead of emitting raw SQL/HTML.
    const query = buildQuery({ q: injection, language: html });
    expect(query).not.toContain("'");
    expect(query).not.toContain("<");
    expect(query).toContain("DROP+TABLE");
    expect(query).toContain("%3Cscript%3E");
  });

  it("silently drops filters over their length bounds instead of truncating", () => {
    const tooLong = "a".repeat(201);
    expect(parseRepoCatalogParams({ q: tooLong }).q).toBeUndefined();
    expect(parseRepoCatalogParams({ q: "a".repeat(200) }).q).toHaveLength(200);
    expect(parseRepoCatalogParams({ language: "a".repeat(101) }).language).toBeUndefined();
    expect(parseRepoCatalogParams({ cursor: "a".repeat(4097) }).cursor).toBeUndefined();
    expect(parseIssuesExplorerParams({ label: "a".repeat(101) }).label).toBeUndefined();
  });

  it("rejects out-of-range, non-integer and hostile numeric values", () => {
    for (const minStars of ["-1", "1.5", "1000001", "1e10", "Infinity", "NaN", "0x10", "100abc"]) {
      expect(parseRepoCatalogParams({ minStars }).minStars).toBeUndefined();
    }
    expect(parseRepoCatalogParams({ minStars: "0" }).minStars).toBe(0);
    expect(parseRepoCatalogParams({ minStars: "1000000" }).minStars).toBe(1_000_000);
    expect(parseRepoCatalogParams({ pushedWithinDays: "0" }).pushedWithinDays).toBeUndefined();
    expect(parseRepoCatalogParams({ pushedWithinDays: "3651" }).pushedWithinDays).toBeUndefined();
  });

  it("ignores extra search params and takes only the first value of repeated params", () => {
    const params = parseRepoCatalogParams({
      sort: ["stars", "newest"],
      language: ["Go", "Rust"],
      unexpected: "value",
      __proto__: "polluted",
    });
    expect(params.sort).toBe("stars");
    expect(params.language).toBe("Go");
    expect("unexpected" in params).toBe(false);
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
  });

  it("accepts control characters only as inert strings within bounds", () => {
    const params = parseRepoCatalogParams({ q: "line1\nline2\u0000end" });
    expect(params.q).toBe("line1\nline2\u0000end");
    expect(buildQuery({ q: params.q }).includes("\n")).toBe(false);
  });
});
