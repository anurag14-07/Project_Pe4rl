import { describe, expect, it } from "vitest";
import {
  buildQuery,
  parseIssuesExplorerParams,
  parseRepoCatalogParams,
  parseRepoIssuesParams,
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

describe("issues explorer params", () => {
  it("parses difficulty and rating filters", () => {
    expect(
      parseIssuesExplorerParams({ difficulty: "easy", minRating: "100", maxRating: "800" }),
    ).toMatchObject({ difficulty: "easy", minRating: 100, maxRating: 800 });
  });

  it("parses rating ranges, validates bounds/step, and drops inverted ranges", () => {
    expect(parseIssuesExplorerParams({ minRating: "100", maxRating: "3000" })).toMatchObject({
      minRating: 100,
      maxRating: 3000,
    });
    expect(parseIssuesExplorerParams({ minRating: "650" })).toMatchObject({
      minRating: undefined,
    });
    expect(parseIssuesExplorerParams({ minRating: "50", maxRating: "3100" })).toMatchObject({
      minRating: undefined,
      maxRating: undefined,
    });
    const inverted = parseIssuesExplorerParams({ minRating: "800", maxRating: "100" });
    expect(inverted.minRating).toBeUndefined();
    expect(inverted.maxRating).toBeUndefined();
  });
});

describe("repo issues params", () => {
  it("defaults sort to updated", () => {
    expect(parseRepoIssuesParams({ difficulty: "easy" }).sort).toBe("updated");
    expect(parseRepoIssuesParams({ sort: "discussed" }).sort).toBe("discussed");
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
