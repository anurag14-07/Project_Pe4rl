import { describe, expect, it } from "vitest";
import { MILESTONES, PROVISIONAL_GRACE_MS } from "./constants";
import { milestoneFor, nextMilestone } from "./milestones";

describe("MILESTONES", () => {
  it("is the ordered nine-step ladder with nullable reward notes", () => {
    expect(MILESTONES.map((milestone) => [milestone.points, milestone.name])).toEqual([
      [50, "Awakened"],
      [200, "Kindled"],
      [500, "Blazing"],
      [1000, "Radiant"],
      [2000, "Brilliant"],
      [4000, "Luminary"],
      [7500, "Starforged"],
      [12000, "Celestial"],
      [20000, "Legend"],
    ]);
    expect(MILESTONES.every((milestone) => milestone.rewardNote === null)).toBe(true);
  });
});

describe("milestoneFor", () => {
  it.each([
    { input: -100, expected: null },
    { input: -1, expected: null },
    { input: 0, expected: null },
    { input: 49, expected: null },
    { input: 50, expected: "Awakened" },
    { input: 199, expected: "Awakened" },
    { input: 200, expected: "Kindled" },
    { input: 500, expected: "Blazing" },
    { input: 999, expected: "Blazing" },
    { input: 1000, expected: "Radiant" },
    { input: 2000, expected: "Brilliant" },
    { input: 3999, expected: "Brilliant" },
    { input: 4000, expected: "Luminary" },
    { input: 7499, expected: "Luminary" },
    { input: 7500, expected: "Starforged" },
    { input: 12000, expected: "Celestial" },
    { input: 19999, expected: "Celestial" },
    { input: 20000, expected: "Legend" },
    { input: 1_000_000, expected: "Legend" },
    { input: Number.MAX_SAFE_INTEGER, expected: "Legend" },
  ])("maps $input to $expected", ({ input, expected }) => {
    expect(milestoneFor(input)?.name ?? null).toBe(expected);
  });

  it("rejects non-integer input", () => {
    expect(() => milestoneFor(50.5)).toThrow();
    expect(() => milestoneFor(Number.NaN)).toThrow();
    expect(() => milestoneFor(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => milestoneFor("50" as never)).toThrow();
  });
});

describe("nextMilestone", () => {
  it.each([
    { input: -100, expected: "Awakened" },
    { input: 0, expected: "Awakened" },
    { input: 49, expected: "Awakened" },
    { input: 50, expected: "Kindled" },
    { input: 199, expected: "Kindled" },
    { input: 200, expected: "Blazing" },
    { input: 1000, expected: "Brilliant" },
    { input: 4000, expected: "Starforged" },
    { input: 12000, expected: "Legend" },
    { input: 19999, expected: "Legend" },
    { input: 20000, expected: null },
    { input: 1_000_000, expected: null },
    { input: Number.MAX_SAFE_INTEGER, expected: null },
  ])("returns the next threshold for $input", ({ input, expected }) => {
    expect(nextMilestone(input)?.name ?? null).toBe(expected);
  });

  it("rejects non-integer input", () => {
    expect(() => nextMilestone(50.5)).toThrow();
    expect(() => nextMilestone(Number.NaN)).toThrow();
    expect(() => nextMilestone(null as never)).toThrow();
  });

  it("uses the named 24h provisional grace constant", () => {
    expect(PROVISIONAL_GRACE_MS).toBe(24 * 3_600_000);
  });
});
