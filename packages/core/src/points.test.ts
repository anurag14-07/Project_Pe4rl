import { describe, expect, it } from "vitest";
import { AWARD_BLOCK_CODES } from "./constants";
import { type AwardForMergedPrInput, awardForMergedPr, pointsForRating } from "./points";

const baseAward: AwardForMergedPrInput = {
  pointsAtClaim: 120,
  prAdditions: 10,
  prDeletions: 5,
  touchesTests: false,
  prAuthor: "contributor",
  repoOwner: "owner",
  mergedBy: "maintainer",
  repoMaintainers: ["maintainer", "reviewer"],
  repoStars: 500,
  repoAgeDays: 400,
  userMonthlyPointsInRepo: 0,
};

function award(overrides: Partial<AwardForMergedPrInput>): AwardForMergedPrInput {
  return { ...baseAward, ...overrides };
}

describe("pointsForRating", () => {
  const validCases = [
    { rating: 100, expected: 10 },
    { rating: 500, expected: 50 },
    { rating: 600, expected: 60 },
    { rating: 1200, expected: 120 },
    { rating: 2000, expected: 200 },
    { rating: 3000, expected: 300 },
  ];

  it.each(validCases)("returns $expected points for rating $rating", ({ rating, expected }) => {
    expect(pointsForRating(rating)).toBe(expected);
  });

  it.each([
    ["below minimum", 0],
    ["not a step", 650],
    ["above maximum", 3100],
    ["fractional", 600.5],
    ["null", null],
    ["string", "600"],
    ["object", {}],
  ])("rejects invalid rating: %s", (_name, invalid) => {
    expect(() => pointsForRating(invalid as never)).toThrow();
  });
});

describe("awardForMergedPr", () => {
  const cases: Array<{
    name: string;
    input: AwardForMergedPrInput;
    expectedPoints: number;
    expectedBlock?: string;
    reasonContains?: string;
  }> = [
    {
      name: "easy-band 60-point claim with a full diff awards 60",
      input: award({ pointsAtClaim: 60 }),
      expectedPoints: 60,
    },
    {
      name: "medium-band 120-point claim with a full diff awards 120",
      input: award({ pointsAtClaim: 120 }),
      expectedPoints: 120,
    },
    {
      name: "hard-band 200-point claim with a full diff awards 200",
      input: award({ pointsAtClaim: 200 }),
      expectedPoints: 200,
    },
    {
      name: "4 changed lines caps a hard claim at 40",
      input: award({ pointsAtClaim: 200, prAdditions: 2, prDeletions: 2 }),
      expectedPoints: 40,
      reasonContains: "low-diff cap 40",
    },
    {
      name: "exactly 5 changed lines keeps the full hard award",
      input: award({ pointsAtClaim: 200, prAdditions: 2, prDeletions: 3 }),
      expectedPoints: 200,
    },
    {
      name: "touching tests multiplies 60 by 6/5 to 72",
      input: award({ pointsAtClaim: 60, touchesTests: true }),
      expectedPoints: 72,
    },
    {
      name: "touching tests multiplies 120 by 6/5 to 144",
      input: award({ pointsAtClaim: 120, touchesTests: true }),
      expectedPoints: 144,
    },
    {
      name: "touching tests multiplies 200 by 6/5 to 240",
      input: award({ pointsAtClaim: 200, touchesTests: true }),
      expectedPoints: 240,
    },
    {
      name: "low-diff cap applies before the tests multiplier (40 -> 48)",
      input: award({
        pointsAtClaim: 200,
        prAdditions: 1,
        prDeletions: 1,
        touchesTests: true,
      }),
      expectedPoints: 48,
      reasonContains: "40 -> 48",
    },
    {
      name: "monthly award exactly at the cap is allowed",
      input: award({ pointsAtClaim: 120, monthlyRepoCap: 120, userMonthlyPointsInRepo: 0 }),
      expectedPoints: 120,
    },
    {
      name: "partial award is clamped to the remaining monthly cap",
      input: award({ pointsAtClaim: 120, monthlyRepoCap: 120, userMonthlyPointsInRepo: 100 }),
      expectedPoints: 20,
      reasonContains: "clamped",
    },
    {
      name: "tests bonus is clamped to the remaining monthly cap",
      input: award({
        pointsAtClaim: 120,
        touchesTests: true,
        monthlyRepoCap: 80,
        userMonthlyPointsInRepo: 40,
      }),
      expectedPoints: 40,
    },
    {
      name: "exhausted monthly cap blocks the award",
      input: award({ pointsAtClaim: 120, monthlyRepoCap: 120, userMonthlyPointsInRepo: 120 }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.MONTHLY_REPO_CAP_REACHED,
    },
    {
      name: "usage above the monthly cap also blocks the award",
      input: award({ pointsAtClaim: 120, monthlyRepoCap: 120, userMonthlyPointsInRepo: 145 }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.MONTHLY_REPO_CAP_REACHED,
    },
    {
      name: "zero monthly cap blocks the award",
      input: award({ pointsAtClaim: 60, monthlyRepoCap: 0 }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.MONTHLY_REPO_CAP_REACHED,
    },
    {
      name: "negative monthly usage is treated as zero",
      input: award({ pointsAtClaim: 120, monthlyRepoCap: 120, userMonthlyPointsInRepo: -50 }),
      expectedPoints: 120,
      reasonContains: "treated as 0",
    },
    {
      name: "omitted monthly cap uses the default 1200 point cap",
      input: award({ pointsAtClaim: 1300 }),
      expectedPoints: 1200,
      reasonContains: "Monthly cap 1200",
    },
    {
      name: "null monthly cap uses the default 1200 point cap",
      input: award({ pointsAtClaim: 1300, monthlyRepoCap: null }),
      expectedPoints: 1200,
    },
    {
      name: "author matching repo owner (case-insensitive) is blocked",
      input: award({ prAuthor: " Owner ", mergedBy: "maintainer" }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.AUTHOR_IS_OWNER,
    },
    {
      name: "author matching a maintainer (case-insensitive) is blocked",
      input: award({ prAuthor: " REVIEWER " }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.AUTHOR_IS_MAINTAINER,
    },
    {
      name: "author merging their own PR (case-insensitive) is blocked",
      input: award({ prAuthor: "Contributor", mergedBy: "contributor" }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.SELF_MERGED,
    },
    {
      name: "repository under 14 days old is blocked",
      input: award({ repoAgeDays: 13.9 }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.REPO_TOO_YOUNG,
    },
    {
      name: "repository exactly 14 days old is allowed",
      input: award({ repoAgeDays: 14, repoStars: 10, pointsAtClaim: 60 }),
      expectedPoints: 60,
    },
    {
      name: "repository with 9 stars is blocked",
      input: award({ repoStars: 9 }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.REPO_TOO_SMALL,
    },
    {
      name: "repository with exactly 10 stars is allowed",
      input: award({ repoStars: 10, pointsAtClaim: 60 }),
      expectedPoints: 60,
    },
    {
      name: "owner block wins over every later block",
      input: award({
        prAuthor: "owner",
        repoOwner: "owner",
        repoMaintainers: ["owner"],
        mergedBy: "owner",
        repoAgeDays: 1,
        repoStars: 0,
        monthlyRepoCap: 0,
        userMonthlyPointsInRepo: 1200,
      }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.AUTHOR_IS_OWNER,
    },
    {
      name: "maintainer block wins over self-merge, repo and cap blocks",
      input: award({
        prAuthor: "reviewer",
        repoMaintainers: ["reviewer"],
        mergedBy: "reviewer",
        repoAgeDays: 1,
        repoStars: 0,
        monthlyRepoCap: 0,
      }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.AUTHOR_IS_MAINTAINER,
    },
    {
      name: "self-merge block wins over repo and cap blocks",
      input: award({
        prAuthor: "contributor",
        mergedBy: "Contributor",
        repoAgeDays: 1,
        repoStars: 0,
        monthlyRepoCap: 0,
      }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.SELF_MERGED,
    },
    {
      name: "too-young block wins over too-small and cap blocks",
      input: award({
        repoAgeDays: 13,
        repoStars: 0,
        monthlyRepoCap: 0,
      }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.REPO_TOO_YOUNG,
    },
    {
      name: "too-small block wins over the monthly cap block",
      input: award({
        repoStars: 9,
        monthlyRepoCap: 0,
      }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.REPO_TOO_SMALL,
    },
    {
      name: "zero frozen claim points award zero without blocking",
      input: award({ pointsAtClaim: 0, prAdditions: 0, prDeletions: 0, touchesTests: true }),
      expectedPoints: 0,
    },
    {
      name: "huge values are clamped by the monthly cap",
      input: award({
        pointsAtClaim: 1_000_000_000,
        touchesTests: true,
        monthlyRepoCap: 2_000_000_000,
        userMonthlyPointsInRepo: 0,
      }),
      expectedPoints: 1_200_000_000,
    },
  ];

  it.each(cases)("$name", ({ input, expectedPoints, expectedBlock, reasonContains }) => {
    const result = awardForMergedPr(input);

    expect(result.points).toBe(expectedPoints);
    expect(result.reasons.length).toBeGreaterThan(0);
    if (expectedBlock === undefined) {
      expect(result).not.toHaveProperty("blocked");
    } else {
      expect(result.blocked?.code).toBe(expectedBlock);
      expect(result.blocked?.message.length).toBeGreaterThan(0);
    }
    if (reasonContains !== undefined) {
      expect(result.reasons.join(" ")).toContain(reasonContains);
    }
  });

  it("reports the frozen start points and final award in reasons", () => {
    const result = awardForMergedPr(award({ pointsAtClaim: 120, touchesTests: true }));

    expect(result.reasons.join(" ")).toContain("Frozen claim award starts at 120 points");
    expect(result.reasons.join(" ")).toContain("Awarded 144 points");
    expect(Object.keys(result).sort()).toEqual(["points", "reasons"]);
  });

  it("rejects invalid inputs with zod", () => {
    expect(() => awardForMergedPr(award({ pointsAtClaim: -1 }))).toThrow();
    expect(() => awardForMergedPr(award({ prAdditions: -1 }))).toThrow();
    expect(() => awardForMergedPr(award({ prDeletions: 1.5 }))).toThrow();
    expect(() => awardForMergedPr(award({ touchesTests: "yes" as unknown as boolean }))).toThrow();
    expect(() => awardForMergedPr(award({ prAuthor: "   " }))).toThrow();
    expect(() => awardForMergedPr(award({ repoOwner: "" }))).toThrow();
    expect(() => awardForMergedPr(award({ mergedBy: "" }))).toThrow();
    expect(() => awardForMergedPr(award({ repoMaintainers: [""] }))).toThrow();
    expect(() => awardForMergedPr(award({ repoStars: -1 }))).toThrow();
    expect(() => awardForMergedPr(award({ repoAgeDays: -1 }))).toThrow();
    expect(() => awardForMergedPr(award({ repoAgeDays: Number.NaN }))).toThrow();
    expect(() => awardForMergedPr(award({ repoAgeDays: Number.POSITIVE_INFINITY }))).toThrow();
    expect(() => awardForMergedPr(award({ userMonthlyPointsInRepo: 0.5 }))).toThrow();
    expect(() => awardForMergedPr(award({ monthlyRepoCap: -1 }))).toThrow();
  });
});
