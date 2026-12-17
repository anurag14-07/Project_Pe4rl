import { describe, expect, it } from "vitest";
import { AWARD_BLOCK_CODES } from "./constants";
import { type AwardForMergedPrInput, awardForMergedPr, basePoints } from "./points";

const baseAward: AwardForMergedPrInput = {
  pointsAtClaim: 30,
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

describe("basePoints", () => {
  const validCases = [
    { tier: "easy" as const, expected: 10 },
    { tier: "medium" as const, expected: 30 },
    { tier: "hard" as const, expected: 80 },
  ];

  it.each(validCases)("returns $expected for $tier", ({ tier, expected }) => {
    expect(basePoints(tier)).toBe(expected);
  });

  it.each([
    ["unknown tier", "expert"],
    ["empty string", ""],
    ["null", null],
    ["undefined", undefined],
    ["number", 2],
    ["object", {}],
  ])("rejects invalid tier: %s", (_name, invalid) => {
    expect(() => basePoints(invalid as never)).toThrow();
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
      name: "easy claim with a full diff awards 10",
      input: award({ pointsAtClaim: 10 }),
      expectedPoints: 10,
    },
    {
      name: "medium claim with a full diff awards 30",
      input: award({ pointsAtClaim: 30 }),
      expectedPoints: 30,
    },
    {
      name: "hard claim with a full diff awards 80",
      input: award({ pointsAtClaim: 80 }),
      expectedPoints: 80,
    },
    {
      name: "4 changed lines caps a hard claim at 10",
      input: award({ pointsAtClaim: 80, prAdditions: 2, prDeletions: 2 }),
      expectedPoints: 10,
      reasonContains: "low-diff cap 10",
    },
    {
      name: "exactly 5 changed lines keeps the full hard award",
      input: award({ pointsAtClaim: 80, prAdditions: 2, prDeletions: 3 }),
      expectedPoints: 80,
    },
    {
      name: "touching tests multiplies easy 10 by 6/5 to 12",
      input: award({ pointsAtClaim: 10, touchesTests: true }),
      expectedPoints: 12,
    },
    {
      name: "touching tests multiplies medium 30 by 6/5 to 36",
      input: award({ pointsAtClaim: 30, touchesTests: true }),
      expectedPoints: 36,
    },
    {
      name: "touching tests multiplies hard 80 by 6/5 to 96",
      input: award({ pointsAtClaim: 80, touchesTests: true }),
      expectedPoints: 96,
    },
    {
      name: "low-diff cap applies before the tests multiplier (10 -> 12)",
      input: award({
        pointsAtClaim: 80,
        prAdditions: 1,
        prDeletions: 1,
        touchesTests: true,
      }),
      expectedPoints: 12,
      reasonContains: "10 -> 12",
    },
    {
      name: "monthly award exactly at the cap is allowed",
      input: award({ pointsAtClaim: 30, monthlyRepoCap: 30, userMonthlyPointsInRepo: 0 }),
      expectedPoints: 30,
    },
    {
      name: "partial award is clamped to the remaining monthly cap",
      input: award({ pointsAtClaim: 30, monthlyRepoCap: 30, userMonthlyPointsInRepo: 25 }),
      expectedPoints: 5,
      reasonContains: "clamped",
    },
    {
      name: "tests bonus is clamped to the remaining monthly cap",
      input: award({
        pointsAtClaim: 30,
        touchesTests: true,
        monthlyRepoCap: 20,
        userMonthlyPointsInRepo: 10,
      }),
      expectedPoints: 10,
    },
    {
      name: "exhausted monthly cap blocks the award",
      input: award({ pointsAtClaim: 30, monthlyRepoCap: 30, userMonthlyPointsInRepo: 30 }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.MONTHLY_REPO_CAP_REACHED,
    },
    {
      name: "usage above the monthly cap also blocks the award",
      input: award({ pointsAtClaim: 30, monthlyRepoCap: 30, userMonthlyPointsInRepo: 45 }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.MONTHLY_REPO_CAP_REACHED,
    },
    {
      name: "zero monthly cap blocks the award",
      input: award({ pointsAtClaim: 10, monthlyRepoCap: 0 }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.MONTHLY_REPO_CAP_REACHED,
    },
    {
      name: "negative monthly usage is treated as zero",
      input: award({ pointsAtClaim: 30, monthlyRepoCap: 30, userMonthlyPointsInRepo: -50 }),
      expectedPoints: 30,
      reasonContains: "treated as 0",
    },
    {
      name: "omitted monthly cap uses the default 300 point cap",
      input: award({ pointsAtClaim: 400 }),
      expectedPoints: 300,
      reasonContains: "Monthly cap 300",
    },
    {
      name: "null monthly cap uses the default 300 point cap",
      input: award({ pointsAtClaim: 400, monthlyRepoCap: null }),
      expectedPoints: 300,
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
      input: award({ repoAgeDays: 14, repoStars: 10, pointsAtClaim: 10 }),
      expectedPoints: 10,
    },
    {
      name: "repository with 9 stars is blocked",
      input: award({ repoStars: 9 }),
      expectedPoints: 0,
      expectedBlock: AWARD_BLOCK_CODES.REPO_TOO_SMALL,
    },
    {
      name: "repository with exactly 10 stars is allowed",
      input: award({ repoStars: 10, pointsAtClaim: 10 }),
      expectedPoints: 10,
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
        userMonthlyPointsInRepo: 300,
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
    const result = awardForMergedPr(award({ pointsAtClaim: 30, touchesTests: true }));

    expect(result.reasons.join(" ")).toContain("Frozen claim award starts at 30 points");
    expect(result.reasons.join(" ")).toContain("Awarded 36 points");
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
