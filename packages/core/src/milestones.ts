import { MILESTONES } from "./constants";
import { integerSchema, type MilestoneDefinition } from "./types";

export type Milestone = MilestoneDefinition;
export const milestoneInputSchema = integerSchema;

/**
 * Highest milestone whose threshold is at or below the given total points.
 * Negative totals and totals below the first threshold (50) have no milestone.
 *
 * @example
 * milestoneFor(50)?.name === "Awakened";
 * milestoneFor(20_000)?.name === "Legend";
 */
export function milestoneFor(points: number): Milestone | null {
  const parsed = milestoneInputSchema.parse(points);
  let current: Milestone | null = null;
  for (const milestone of MILESTONES) {
    if (parsed >= milestone.points) {
      current = milestone;
    } else {
      break;
    }
  }
  return current;
}

/**
 * Lowest milestone whose threshold is strictly above the given total points.
 * Returns null when the total is at or above the highest milestone (20,000).
 *
 * @example
 * nextMilestone(50)?.name === "Kindled";
 * nextMilestone(20_000) === null;
 */
export function nextMilestone(points: number): Milestone | null {
  const parsed = milestoneInputSchema.parse(points);
  for (const milestone of MILESTONES) {
    if (milestone.points > parsed) {
      return milestone;
    }
  }
  return null;
}
