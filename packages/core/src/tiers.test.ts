import { describe, expect, it } from "vitest";
import { userTier } from "./tiers";

describe("userTier", () => {
  const cases: Array<{
    name: string;
    input: number;
    tierKey: string;
    tierName: string;
    colorToken: string;
    totalPoints: number;
    nextKey: string | null;
    into: number;
    span: number | null;
    toNext: number | null;
    ratio: number;
  }> = [
    {
      name: "negative totals are treated as zero and stay novice",
      input: -100,
      tierKey: "novice",
      tierName: "Novice",
      colorToken: "tier-novice",
      totalPoints: 0,
      nextKey: "contributor",
      into: 0,
      span: 200,
      toNext: 200,
      ratio: 0,
    },
    {
      name: "zero points start novice",
      input: 0,
      tierKey: "novice",
      tierName: "Novice",
      colorToken: "tier-novice",
      totalPoints: 0,
      nextKey: "contributor",
      into: 0,
      span: 200,
      toNext: 200,
      ratio: 0,
    },
    {
      name: "199 points is one point below contributor",
      input: 199,
      tierKey: "novice",
      tierName: "Novice",
      colorToken: "tier-novice",
      totalPoints: 199,
      nextKey: "contributor",
      into: 199,
      span: 200,
      toNext: 1,
      ratio: 199 / 200,
    },
    {
      name: "200 points reaches contributor exactly",
      input: 200,
      tierKey: "contributor",
      tierName: "Contributor",
      colorToken: "tier-contributor",
      totalPoints: 200,
      nextKey: "adventurer",
      into: 0,
      span: 600,
      toNext: 600,
      ratio: 0,
    },
    {
      name: "799 points is one point below adventurer",
      input: 799,
      tierKey: "contributor",
      tierName: "Contributor",
      colorToken: "tier-contributor",
      totalPoints: 799,
      nextKey: "adventurer",
      into: 599,
      span: 600,
      toNext: 1,
      ratio: 599 / 600,
    },
    {
      name: "800 points reaches adventurer exactly",
      input: 800,
      tierKey: "adventurer",
      tierName: "Adventurer",
      colorToken: "tier-adventurer",
      totalPoints: 800,
      nextKey: "veteran",
      into: 0,
      span: 1600,
      toNext: 1600,
      ratio: 0,
    },
    {
      name: "2399 points is one point below veteran",
      input: 2399,
      tierKey: "adventurer",
      tierName: "Adventurer",
      colorToken: "tier-adventurer",
      totalPoints: 2399,
      nextKey: "veteran",
      into: 1599,
      span: 1600,
      toNext: 1,
      ratio: 1599 / 1600,
    },
    {
      name: "2400 points reaches veteran exactly",
      input: 2400,
      tierKey: "veteran",
      tierName: "Veteran",
      colorToken: "tier-veteran",
      totalPoints: 2400,
      nextKey: "legend",
      into: 0,
      span: 3600,
      toNext: 3600,
      ratio: 0,
    },
    {
      name: "5999 points is one point below legend",
      input: 5999,
      tierKey: "veteran",
      tierName: "Veteran",
      colorToken: "tier-veteran",
      totalPoints: 5999,
      nextKey: "legend",
      into: 3599,
      span: 3600,
      toNext: 1,
      ratio: 3599 / 3600,
    },
    {
      name: "6000 points reaches legend and tops out progress",
      input: 6000,
      tierKey: "legend",
      tierName: "Legend",
      colorToken: "tier-legend",
      totalPoints: 6000,
      nextKey: null,
      into: 0,
      span: null,
      toNext: null,
      ratio: 1,
    },
    {
      name: "points above legend keep the top tier",
      input: 9000,
      tierKey: "legend",
      tierName: "Legend",
      colorToken: "tier-legend",
      totalPoints: 9000,
      nextKey: null,
      into: 3000,
      span: null,
      toNext: null,
      ratio: 1,
    },
    {
      name: "largest safe integer stays at legend",
      input: Number.MAX_SAFE_INTEGER,
      tierKey: "legend",
      tierName: "Legend",
      colorToken: "tier-legend",
      totalPoints: Number.MAX_SAFE_INTEGER,
      nextKey: null,
      into: Number.MAX_SAFE_INTEGER - 6000,
      span: null,
      toNext: null,
      ratio: 1,
    },
  ];

  it.each(cases)(
    "$name",
    ({ input, tierKey, tierName, colorToken, totalPoints, nextKey, into, span, toNext, ratio }) => {
      const result = userTier(input);

      expect(result.tier).toEqual({
        key: tierKey,
        name: tierName,
        minPoints: expect.any(Number),
        colorToken,
      });
      expect(result.totalPoints).toBe(totalPoints);
      expect(result.nextTier?.key ?? null).toBe(nextKey);
      expect(result.progress.pointsIntoCurrentTier).toBe(into);
      expect(result.progress.tierSpanPoints).toBe(span);
      expect(result.progress.pointsToNextTier).toBe(toNext);
      expect(result.progress.ratio).toBeCloseTo(ratio, 10);
      expect(result.reasons.length).toBeGreaterThan(0);
    },
  );

  it("explains negative clamping, next tier progress and top tier", () => {
    expect(userTier(-5).reasons.join(" ")).toContain("treated as 0");
    expect(userTier(250).reasons.join(" ")).toContain("Next tier: Adventurer");
    expect(userTier(6000).reasons.join(" ")).toContain("Top tier reached");
    expect(userTier(250).tier.minPoints).toBe(200);
    expect(userTier(250).nextTier?.minPoints).toBe(800);
  });

  it("rejects invalid inputs with zod", () => {
    expect(() => userTier(1.5)).toThrow();
    expect(() => userTier(Number.NaN)).toThrow();
    expect(() => userTier(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => userTier(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => userTier("75" as never)).toThrow();
    expect(() => userTier(null as never)).toThrow();
    expect(() => userTier(undefined as never)).toThrow();
  });
});
