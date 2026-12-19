import { describe, expect, it } from "vitest";
import { MILESTONES } from "./constants";
import { TIERS, tierByKey, tierFor } from "./tiers";

describe("tiers", () => {
  it("derives every tier from the milestone ladder plus Novice", () => {
    expect(TIERS.map((tier) => [tier.key, tier.minPoints])).toEqual([
      ["tier-novice", 0],
      ["tier-awakened", 50],
      ["tier-kindled", 200],
      ["tier-blazing", 500],
      ["tier-radiant", 1000],
      ["tier-brilliant", 2000],
      ["tier-luminary", 4000],
      ["tier-starforged", 7500],
      ["tier-celestial", 12000],
      ["tier-legend", 20000],
    ]);
    expect(TIERS).toHaveLength(MILESTONES.length + 1);
    expect(new Set(TIERS.map((tier) => tier.key)).size).toBe(TIERS.length);
  });

  it("maps boundaries to the highest tier at or below the total", () => {
    const cases: Array<[number, string, string | null]> = [
      [-100, "Novice", "Awakened"],
      [0, "Novice", "Awakened"],
      [49, "Novice", "Awakened"],
      [50, "Awakened", "Kindled"],
      [199, "Awakened", "Kindled"],
      [200, "Kindled", "Blazing"],
      [500, "Blazing", "Radiant"],
      [999, "Blazing", "Radiant"],
      [1000, "Radiant", "Brilliant"],
      [2000, "Brilliant", "Luminary"],
      [4000, "Luminary", "Starforged"],
      [7500, "Starforged", "Celestial"],
      [12000, "Celestial", "Legend"],
      [19999, "Celestial", "Legend"],
      [20000, "Legend", null],
      [999999, "Legend", null],
    ];
    for (const [points, name, nextName] of cases) {
      const progress = tierFor(points);
      expect(progress.name).toBe(name);
      expect(progress.nextName).toBe(nextName);
    }
  });

  it("reports progress toward the next tier and clamps at the top", () => {
    const novice = tierFor(25);
    expect(novice).toMatchObject({
      key: "tier-novice",
      minPoints: 0,
      nextKey: "tier-awakened",
      nextMinPoints: 50,
      pointsToNext: 25,
      spanPoints: 50,
      progressRatio: 0.5,
    });
    expect(novice.reasons[0]).toContain("Novice");

    const awakened = tierFor(50);
    expect(awakened).toMatchObject({
      pointsToNext: 150,
      spanPoints: 150,
      progressRatio: 0,
    });

    const legend = tierFor(20_000);
    expect(legend).toMatchObject({
      key: "tier-legend",
      nextKey: null,
      nextName: null,
      nextMinPoints: null,
      pointsToNext: null,
      spanPoints: null,
      progressRatio: 1,
    });
  });

  it("clamps negative totals to Novice with an explanatory reason", () => {
    const progress = tierFor(-50);
    expect(progress.key).toBe("tier-novice");
    expect(progress.pointsToNext).toBe(50);
    expect(progress.progressRatio).toBe(0);
    expect(progress.reasons[0]).toContain("Negative totals are clamped");
  });

  it("rejects non-integer totals and looks up tiers by key", () => {
    expect(() => tierFor(10.5)).toThrow();
    expect(tierByKey("tier-awakened")?.name).toBe("Awakened");
    expect(tierByKey("missing")).toBeNull();
  });
});
