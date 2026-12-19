import { MILESTONES } from "./constants";
import { integerSchema } from "./types";

/**
 * Named progression tiers shown as small badges and profile progress.
 * The milestone ladder in constants.ts is the single source of truth for
 * thresholds; tiers add the base "Novice" entry below the first milestone and
 * stable kebab-case keys for CSS hooks.
 */
export interface TierDefinition {
  readonly key: string;
  readonly name: string;
  readonly minPoints: number;
  readonly caption: string;
}

function slugifyTierName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export const TIERS: readonly TierDefinition[] = Object.freeze([
  {
    key: "tier-novice",
    name: "Novice",
    minPoints: 0,
    caption: "Every expert starts here. Merge your first issue to awaken.",
  },
  ...MILESTONES.map((milestone) => ({
    key: `tier-${slugifyTierName(milestone.name)}`,
    name: milestone.name,
    minPoints: milestone.points,
    caption: milestone.caption,
  })),
]);

export interface TierProgress extends TierDefinition {
  /** Next tier key, or null at the top tier. */
  readonly nextKey: string | null;
  /** Next tier name, or null at the top tier. */
  readonly nextName: string | null;
  /** Next tier threshold, or null at the top tier. */
  readonly nextMinPoints: number | null;
  /** Points still required for the next tier (0 at the top tier). */
  readonly pointsToNext: number | null;
  /** Size of the current tier band in points (null at the top tier). */
  readonly spanPoints: number | null;
  /** Fraction of progress through the current tier band, clamped 0..1. */
  readonly progressRatio: number;
  /** Human-readable explanation of how the tier and progress were derived. */
  readonly reasons: string[];
}

export const tierForInputSchema = integerSchema;

/**
 * Highest tier whose minimum threshold is at or below the total points.
 * Negative totals are clamped to zero (Novice). Progress is clamped to 0..1;
 * the top tier reports progress 1 with null next-tier fields.
 *
 * @example
 * tierFor(49).name === "Novice";
 * tierFor(50).name === "Awakened";
 * tierFor(20_000).nextName === null;
 */
export function tierFor(points: number): TierProgress {
  const parsed = tierForInputSchema.parse(points);
  const clamped = Math.max(0, parsed);

  let index = 0;
  for (let cursor = 0; cursor < TIERS.length; cursor += 1) {
    const tier = TIERS[cursor];
    if (tier !== undefined && clamped >= tier.minPoints) {
      index = cursor;
    }
  }

  const current = TIERS[index];
  if (current === undefined) {
    throw new Error("Tier ladder is empty");
  }
  const next = TIERS[index + 1] ?? null;

  const reasons: string[] = [];
  if (parsed < 0) {
    reasons.push("Negative totals are clamped to 0 points and placed in Novice.");
  }

  if (next === null) {
    reasons.push(
      `${current.name} is the top tier at ${current.minPoints} points; no higher tier remains.`,
    );
    return {
      ...current,
      nextKey: null,
      nextName: null,
      nextMinPoints: null,
      pointsToNext: null,
      spanPoints: null,
      progressRatio: 1,
      reasons,
    };
  }

  const spanPoints = next.minPoints - current.minPoints;
  const pointsToNext = next.minPoints - clamped;
  const progressRatio =
    spanPoints <= 0 ? 1 : Math.min(1, Math.max(0, (clamped - current.minPoints) / spanPoints));

  reasons.push(
    `${clamped} points places this account in ${current.name} (${current.minPoints}+); ${pointsToNext} points to ${next.name} (${next.minPoints}).`,
  );

  return {
    ...current,
    nextKey: next.key,
    nextName: next.name,
    nextMinPoints: next.minPoints,
    pointsToNext,
    spanPoints,
    progressRatio,
    reasons,
  };
}

/** Look up a tier definition by its stable key. */
export function tierByKey(key: string): TierDefinition | null {
  return TIERS.find((tier) => tier.key === key) ?? null;
}
