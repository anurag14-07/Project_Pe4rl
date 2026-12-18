import { describe, expect, it } from "vitest";
import {
  buildQuery,
  parseIssuesExplorerParams,
  parseRepoCatalogParams,
  parseRepoIssuesParams,
  ratingRangeBounds,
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
