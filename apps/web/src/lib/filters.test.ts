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
  it("parses points range and drops inverted ranges", () => {
    expect(parseIssuesExplorerParams({ minPoints: "10", maxPoints: "30" })).toMatchObject({
      minPoints: 10,
      maxPoints: 30,
    });
    const inverted = parseIssuesExplorerParams({ minPoints: "50", maxPoints: "10" });
    expect(inverted.minPoints).toBeUndefined();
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
