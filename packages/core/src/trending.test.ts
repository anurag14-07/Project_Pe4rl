import { describe, expect, it } from "vitest";
import golden from "./fixtures/trending-golden.json" with { type: "json" };
import { type TrendingScoreInput, trendingScore } from "./trending";

interface TrendingGoldenCase {
  id: string;
  description: string;
  input: TrendingScoreInput;
  expectedScore: number;
}

describe("trendingScore", () => {
  const cases: Array<{
    name: string;
    input: TrendingScoreInput;
    expectedScore: number;
  }> = [
    {
      name: "zero stars, forks, good first issues and age zero scores zero",
      input: { starsGained7d: 0, forksGained7d: 0, goodFirstIssueCount: 0, ageDays: 0 },
      expectedScore: 0,
    },
    {
      name: "a single new star scores with the age-zero offset",
      input: { starsGained7d: 1, forksGained7d: 0, goodFirstIssueCount: 0, ageDays: 0 },
      expectedScore: 0.4901,
    },
    {
      name: "three good first issues apply a 15 percent beginner boost",
      input: { starsGained7d: 1, forksGained7d: 0, goodFirstIssueCount: 3, ageDays: 0 },
      expectedScore: 0.5636,
    },
    {
      name: "five good first issues reach the 25 percent boost cap",
      input: { starsGained7d: 1, forksGained7d: 0, goodFirstIssueCount: 5, ageDays: 0 },
      expectedScore: 0.6127,
    },
    {
      name: "one hundred good first issues do not exceed the boost cap",
      input: { starsGained7d: 1, forksGained7d: 0, goodFirstIssueCount: 100, ageDays: 0 },
      expectedScore: 0.6127,
    },
    {
      name: "forks alone contribute at half weight",
      input: { starsGained7d: 0, forksGained7d: 100, goodFirstIssueCount: 0, ageDays: 30 },
      expectedScore: 2.27,
    },
    {
      name: "a month-old project combines stars, forks and good first issues",
      input: { starsGained7d: 40, forksGained7d: 5, goodFirstIssueCount: 2, ageDays: 30 },
      expectedScore: 2.396,
    },
    {
      name: "a one-year-old project decays by the square root of age",
      input: { starsGained7d: 800, forksGained7d: 100, goodFirstIssueCount: 3, ageDays: 365 },
      expectedScore: 2.0613,
    },
    {
      name: "huge age still yields a finite tiny score",
      input: {
        starsGained7d: 1000,
        forksGained7d: 100,
        goodFirstIssueCount: 100,
        ageDays: 1_000_000_000,
      },
      expectedScore: 0.0015,
    },
    {
      name: "largest safe integer star gain stays finite",
      input: {
        starsGained7d: Number.MAX_SAFE_INTEGER,
        forksGained7d: 0,
        goodFirstIssueCount: 0,
        ageDays: 0,
      },
      expectedScore: 25.9768,
    },
  ];

  it.each(cases)("$name", ({ input, expectedScore }) => {
    const result = trendingScore(input);

    expect(result.score).toBe(expectedScore);
    expect(result.reasons.length).toBe(4);
    expect(result.reasons.join(" ")).toContain("Trending score");
  });

  const goldenCases = golden as TrendingGoldenCase[];

  it("keeps 10 golden repos spanning 7 to 1825 days and 0 to 5000 weekly stars", () => {
    expect(goldenCases).toHaveLength(10);
    const ages = goldenCases.map((goldenCase) => goldenCase.input.ageDays);
    const stars = goldenCases.map((goldenCase) => goldenCase.input.starsGained7d);
    expect(Math.min(...ages)).toBe(7);
    expect(Math.max(...ages)).toBe(1825);
    expect(Math.min(...stars)).toBe(0);
    expect(Math.max(...stars)).toBe(5000);
  });

  it.each(goldenCases)("matches golden repo $id ($description)", (goldenCase) => {
    expect(trendingScore(goldenCase.input).score).toBe(goldenCase.expectedScore);
  });

  it("does not collapse clearly different weekly growth to one rounded score", () => {
    const pairs = [
      { ageDays: 365, lowStars: 10, highStars: 500 },
      { ageDays: 1825, lowStars: 50, highStars: 5000 },
      { ageDays: 30, lowStars: 5, highStars: 50 },
    ];

    for (const pair of pairs) {
      const low = trendingScore({
        starsGained7d: pair.lowStars,
        forksGained7d: 0,
        goodFirstIssueCount: 0,
        ageDays: pair.ageDays,
      });
      const high = trendingScore({
        starsGained7d: pair.highStars,
        forksGained7d: 0,
        goodFirstIssueCount: 0,
        ageDays: pair.ageDays,
      });
      expect(high.score).toBeGreaterThan(low.score);
    }
  });

  it("rejects invalid inputs with zod", () => {
    const valid: TrendingScoreInput = {
      starsGained7d: 10,
      forksGained7d: 2,
      goodFirstIssueCount: 1,
      ageDays: 30,
    };
    expect(() => trendingScore({ ...valid, starsGained7d: -1 })).toThrow();
    expect(() => trendingScore({ ...valid, starsGained7d: 1.5 })).toThrow();
    expect(() => trendingScore({ ...valid, forksGained7d: -1 })).toThrow();
    expect(() => trendingScore({ ...valid, goodFirstIssueCount: -1 })).toThrow();
    expect(() => trendingScore({ ...valid, goodFirstIssueCount: 2.5 })).toThrow();
    expect(() => trendingScore({ ...valid, ageDays: -1 })).toThrow();
    expect(() => trendingScore({ ...valid, ageDays: Number.NaN })).toThrow();
    expect(() => trendingScore({ ...valid, ageDays: Number.POSITIVE_INFINITY })).toThrow();
  });
});
