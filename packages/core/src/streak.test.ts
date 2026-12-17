import { describe, expect, it } from "vitest";
import { computeStreak } from "./streak";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
// 2024-01-01T00:00:00Z was a Monday.
const MONDAY = 1_704_067_200_000;

function week(index: number): number {
  return MONDAY + index * WEEK_MS;
}

const WEDNESDAY_NOON = week(0) + 2 * DAY_MS + 12 * 3_600_000;

describe("computeStreak", () => {
  const cases: Array<{
    name: string;
    events: number[];
    today: number;
    expectedCurrent: number;
    expectedBest: number;
    expectedActiveWeeks: number[];
    expectedCurrentWeekStart?: number;
  }> = [
    {
      name: "no events gives zero streaks and no active weeks",
      events: [],
      today: WEDNESDAY_NOON,
      expectedCurrent: 0,
      expectedBest: 0,
      expectedActiveWeeks: [],
    },
    {
      name: "one event in the current UTC week gives a current streak of one",
      events: [week(0) + 3_600_000],
      today: WEDNESDAY_NOON,
      expectedCurrent: 1,
      expectedBest: 1,
      expectedActiveWeeks: [week(0)],
    },
    {
      name: "previous week activity keeps the current streak alive during an empty current week",
      events: [week(-1) + DAY_MS],
      today: WEDNESDAY_NOON,
      expectedCurrent: 1,
      expectedBest: 1,
      expectedActiveWeeks: [week(-1)],
    },
    {
      name: "a full inactive week resets the current streak to zero",
      events: [week(-2) + DAY_MS],
      today: WEDNESDAY_NOON,
      expectedCurrent: 0,
      expectedBest: 1,
      expectedActiveWeeks: [week(-2)],
    },
    {
      name: "grace preserves a multi-week streak through the current inactive week",
      events: [week(-2), week(-1)],
      today: WEDNESDAY_NOON,
      expectedCurrent: 2,
      expectedBest: 2,
      expectedActiveWeeks: [week(-2), week(-1)],
    },
    {
      name: "activity in the current week adds to last week's run and skips the gap",
      events: [week(-3), week(-1), week(0)],
      today: WEDNESDAY_NOON,
      expectedCurrent: 2,
      expectedBest: 2,
      expectedActiveWeeks: [week(-3), week(-1), week(0)],
    },
    {
      name: "best streak can exceed the current streak after a gap",
      events: [week(-3), week(-2), week(0)],
      today: WEDNESDAY_NOON,
      expectedCurrent: 1,
      expectedBest: 2,
      expectedActiveWeeks: [week(-3), week(-2), week(0)],
    },
    {
      name: "one event per week gives a streak equal to the number of weeks",
      events: [week(-2) + DAY_MS, week(-1) + 2 * DAY_MS, week(0) + DAY_MS],
      today: WEDNESDAY_NOON,
      expectedCurrent: 3,
      expectedBest: 3,
      expectedActiveWeeks: [week(-2), week(-1), week(0)],
    },
    {
      name: "multiple events in the same UTC week count once",
      events: [week(0), week(0) + 3 * DAY_MS, week(0) + 6 * DAY_MS + 86_399_999],
      today: week(0) + 6 * DAY_MS + 86_399_999,
      expectedCurrent: 1,
      expectedBest: 1,
      expectedActiveWeeks: [week(0)],
    },
    {
      name: "events after today are ignored",
      events: [week(-1), WEDNESDAY_NOON + 1],
      today: WEDNESDAY_NOON,
      expectedCurrent: 1,
      expectedBest: 1,
      expectedActiveWeeks: [week(-1)],
    },
    {
      name: "Monday 00:00 UTC starts a new week and leaves Sunday in the previous week",
      events: [week(0) - 1],
      today: week(0),
      expectedCurrent: 1,
      expectedBest: 1,
      expectedActiveWeeks: [week(-1)],
    },
    {
      name: "negative epoch timestamps still map to Monday UTC weeks",
      events: [-4 * DAY_MS + 12 * 3_600_000],
      today: -DAY_MS,
      expectedCurrent: 1,
      expectedBest: 1,
      expectedActiveWeeks: [-10 * DAY_MS],
      expectedCurrentWeekStart: -3 * DAY_MS,
    },
    {
      name: "best streak tracks the longest of several separated runs",
      events: [week(-10), week(-9), week(-8), week(-5), week(-4), week(-1), week(0)],
      today: WEDNESDAY_NOON,
      expectedCurrent: 2,
      expectedBest: 3,
      expectedActiveWeeks: [week(-10), week(-9), week(-8), week(-5), week(-4), week(-1), week(0)],
    },
  ];

  it.each(cases)(
    "$name",
    ({
      events,
      today,
      expectedCurrent,
      expectedBest,
      expectedActiveWeeks,
      expectedCurrentWeekStart,
    }) => {
      const result = computeStreak(events, today);

      expect(result.current).toBe(expectedCurrent);
      expect(result.best).toBe(expectedBest);
      expect(result.currentWeekStart).toBe(expectedCurrentWeekStart ?? week(0));
      expect(result.activeWeeks).toEqual(expectedActiveWeeks);
      expect(result.reasons.length).toBeGreaterThanOrEqual(2);
    },
  );

  it("explains current, grace, reset, best and future-event handling", () => {
    expect(computeStreak([week(0)], WEDNESDAY_NOON).reasons.join(" ")).toContain(
      "including the current week",
    );
    expect(computeStreak([week(-1)], WEDNESDAY_NOON).reasons.join(" ")).toContain(
      "still alive during the current UTC week",
    );
    expect(computeStreak([], WEDNESDAY_NOON).reasons.join(" ")).toContain("Current streak: 0");
    expect(
      computeStreak([week(-1), WEDNESDAY_NOON + 1], WEDNESDAY_NOON).reasons.join(" "),
    ).toContain("Ignored 1 event(s)");
    expect(computeStreak([week(-1)], WEDNESDAY_NOON).reasons.join(" ")).toContain(
      "Best streak: 1 active UTC week(s) across 1 active week(s).",
    );
  });

  it("handles the largest safe epoch milliseconds deterministically", () => {
    const result = computeStreak([Number.MAX_SAFE_INTEGER], Number.MAX_SAFE_INTEGER);

    expect(result.current).toBe(1);
    expect(result.best).toBe(1);
    expect(result.activeWeeks).toHaveLength(1);
    expect(Number.isFinite(result.currentWeekStart)).toBe(true);
    expect(result.currentWeekStart).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
  });

  it("rejects invalid inputs with zod", () => {
    expect(() => computeStreak([1.5], WEDNESDAY_NOON)).toThrow();
    expect(() => computeStreak([Number.NaN], WEDNESDAY_NOON)).toThrow();
    expect(() => computeStreak([Number.MAX_SAFE_INTEGER + 1], WEDNESDAY_NOON)).toThrow();
    expect(() => computeStreak([], 1.5)).toThrow();
    expect(() => computeStreak([], Number.POSITIVE_INFINITY)).toThrow();
    expect(() => computeStreak("nope" as unknown as number[], WEDNESDAY_NOON)).toThrow();
  });
});
