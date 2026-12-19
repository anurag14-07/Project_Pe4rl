import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MILESTONES } from "./constants";
import { milestoneFor, nextMilestone } from "./milestones";

const TOP_POINTS = 20_000;
const FIRST_POINTS = 50;

describe("milestone properties", () => {
  it("is monotonic in points", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -100_000, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        (points, extra) => {
          const lower = milestoneFor(points);
          const higher = milestoneFor(points + extra);
          const lowerIndex = lower === null ? -1 : MILESTONES.indexOf(lower as never);
          const higherIndex = higher === null ? -1 : MILESTONES.indexOf(higher as never);
          expect(higherIndex).toBeGreaterThanOrEqual(lowerIndex);
        },
      ),
    );
  });

  it("never returns a milestone above the points supplied", () => {
    fc.assert(
      fc.property(fc.integer({ min: -100_000, max: 100_000 }), (points) => {
        const result = milestoneFor(points);
        if (result === null) {
          expect(points).toBeLessThan(FIRST_POINTS);
        } else {
          expect(result.points).toBeLessThanOrEqual(points);
        }
      }),
    );
  });

  it("nextMilestone is always strictly above the points supplied", () => {
    fc.assert(
      fc.property(fc.integer({ min: -100_000, max: 100_000 }), (points) => {
        const result = nextMilestone(points);
        if (result === null) {
          expect(points).toBeGreaterThanOrEqual(TOP_POINTS);
        } else {
          expect(result.points).toBeGreaterThan(points);
        }
      }),
    );
  });
});
