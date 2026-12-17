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
      span: 50,
      toNext: 50,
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
      span: 50,
      toNext: 50,
      ratio: 0,
    },
    {
      name: "49 points is one point below contributor",
      input: 49,
      tierKey: "novice",
      tierName: "Novice",
      colorToken: "tier-novice",
      totalPoints: 49,
      nextKey: "contributor",
      into: 49,
      span: 50,
      toNext: 1,
      ratio: 49 / 50,
    },
    {
      name: "50 points reaches contributor exactly",
      input: 50,
      tierKey: "contributor",
      tierName: "Contributor",
      colorToken: "tier-contributor",
      totalPoints: 50,
      nextKey: "adventurer",
      into: 0,
      span: 150,
      toNext: 150,
      ratio: 0,
    },
    {
      name: "199 points is one point below adventurer",
      input: 199,
      tierKey: "contributor",
      tierName: "Contributor",
      colorToken: "tier-contributor",
      totalPoints: 199,
      nextKey: "adventurer",
      into: 149,
      span: 150,
      toNext: 1,
      ratio: 149 / 150,
    },
    {
      name: "200 points reaches adventurer exactly",
      input: 200,
      tierKey: "adventurer",
      tierName: "Adventurer",
      colorToken: "tier-adventurer",
      totalPoints: 200,
      nextKey: "veteran",
      into: 0,
      span: 400,
      toNext: 400,
      ratio: 0,
    },
    {
      name: "599 points is one point below veteran",
      input: 599,
      tierKey: "adventurer",
      tierName: "Adventurer",
      colorToken: "tier-adventurer",
      totalPoints: 599,
      nextKey: "veteran",
      into: 399,
      span: 400,
      toNext: 1,
      ratio: 399 / 400,
    },
    {
      name: "600 points reaches veteran exactly",
      input: 600,
      tierKey: "veteran",
      tierName: "Veteran",
      colorToken: "tier-veteran",
      totalPoints: 600,
      nextKey: "legend",
      into: 0,
      span: 900,
      toNext: 900,
      ratio: 0,
    },
    {
      name: "1499 points is one point below legend",
      input: 1499,
      tierKey: "veteran",
      tierName: "Veteran",
      colorToken: "tier-veteran",
      totalPoints: 1499,
      nextKey: "legend",
      into: 899,
      span: 900,
      toNext: 1,
      ratio: 899 / 900,
    },
    {
      name: "1500 points reaches legend and tops out progress",
      input: 1500,
      tierKey: "legend",
      tierName: "Legend",
      colorToken: "tier-legend",
      totalPoints: 1500,
      nextKey: null,
      into: 0,
      span: null,
      toNext: null,
      ratio: 1,
    },
    {
      name: "points above legend keep the top tier",
      input: 5000,
      tierKey: "legend",
      tierName: "Legend",
      colorToken: "tier-legend",
      totalPoints: 5000,
      nextKey: null,
      into: 3500,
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
      into: Number.MAX_SAFE_INTEGER - 1500,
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
    expect(userTier(75).reasons.join(" ")).toContain("Next tier: Adventurer");
    expect(userTier(1500).reasons.join(" ")).toContain("Top tier reached");
    expect(userTier(75).tier.minPoints).toBe(50);
    expect(userTier(75).nextTier?.minPoints).toBe(200);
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
