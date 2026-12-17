import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type AwardForMergedPrInput, awardForMergedPr } from "./points";

const arbitraryAwardInput: fc.Arbitrary<AwardForMergedPrInput> = fc.record({
  pointsAtClaim: fc.integer({ min: 0, max: 100_000 }),
  prAdditions: fc.integer({ min: 0, max: 10_000 }),
  prDeletions: fc.integer({ min: 0, max: 10_000 }),
  touchesTests: fc.boolean(),
  prAuthor: fc.constantFrom("alice", "bob", "carol"),
  repoOwner: fc.constant("owner"),
  mergedBy: fc.constantFrom("maintainer", "reviewer", "alice"),
  repoMaintainers: fc.constant(["maintainer", "reviewer"]),
  repoStars: fc.integer({ min: 0, max: 1_000 }),
  repoAgeDays: fc.integer({ min: 0, max: 5_000 }),
  userMonthlyPointsInRepo: fc.integer({ min: -100, max: 2_000 }),
  monthlyRepoCap: fc.integer({ min: 0, max: 2_000 }),
});

describe("awardForMergedPr properties", () => {
  it("never awards more than frozen claim points multiplied by 1.2", () => {
    fc.assert(
      fc.property(arbitraryAwardInput, (input) => {
        const result = awardForMergedPr(input);
        const upperBound = Math.floor((input.pointsAtClaim * 6) / 5);
        expect(result.points).toBeLessThanOrEqual(upperBound);
      }),
    );
  });

  it("never returns negative points and always blocks with zero points", () => {
    fc.assert(
      fc.property(arbitraryAwardInput, (input) => {
        const result = awardForMergedPr(input);
        expect(result.points).toBeGreaterThanOrEqual(0);
        expect(Number.isInteger(result.points)).toBe(true);
        if (result.blocked !== undefined) {
          expect(result.points).toBe(0);
          expect(result.blocked.code.length).toBeGreaterThan(0);
        }
      }),
    );
  });
});
