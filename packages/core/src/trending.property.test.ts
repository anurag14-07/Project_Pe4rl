import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type TrendingScoreInput, trendingScore } from "./trending";

const arbitraryTrendingInput: fc.Arbitrary<TrendingScoreInput> = fc.record({
  starsGained7d: fc.integer({ min: 0, max: 100_000 }),
  forksGained7d: fc.integer({ min: 0, max: 10_000 }),
  goodFirstIssueCount: fc.integer({ min: 0, max: 1_000 }),
  ageDays: fc.integer({ min: 0, max: 10_000 }),
});

describe("trendingScore properties", () => {
  it("is monotonic in stars gained over the last seven days", () => {
    fc.assert(
      fc.property(
        arbitraryTrendingInput,
        fc.integer({ min: 0, max: 10_000 }),
        (input, extraStars) => {
          const lower = trendingScore(input).score;
          const higher = trendingScore({
            ...input,
            starsGained7d: input.starsGained7d + extraStars,
          }).score;
          expect(higher).toBeGreaterThanOrEqual(lower);
        },
      ),
    );
  });

  it("is always finite and non-negative", () => {
    fc.assert(
      fc.property(arbitraryTrendingInput, (input) => {
        const result = trendingScore(input);
        expect(Number.isFinite(result.score)).toBe(true);
        expect(result.score).toBeGreaterThanOrEqual(0);
        expect(result.reasons.length).toBe(4);
      }),
    );
  });
});
