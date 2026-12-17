import { USER_TIER_TOP_PROGRESS_RATIO, USER_TIERS } from "./constants";
import { integerSchema, type TierDefinition, type TierKey } from "./types";

export const userTierInputSchema = integerSchema;

export interface TierInfo {
  key: TierKey;
  name: string;
  minPoints: number;
  colorToken: string;
}

export interface TierProgress {
  pointsIntoCurrentTier: number;
  tierSpanPoints: number | null;
  pointsToNextTier: number | null;
  ratio: number;
}

export interface UserTierResult {
  tier: TierInfo;
  totalPoints: number;
  nextTier: TierInfo | null;
  progress: TierProgress;
  reasons: string[];
}

function toTierInfo(tier: TierDefinition): TierInfo {
  return {
    key: tier.key,
    name: tier.name,
    minPoints: tier.minPoints,
    colorToken: tier.colorToken,
  };
}

/**
 * Map a user's total ledger points to a named tier with a color token and
 * progress toward the next tier. Negative totals are treated as zero. The top
 * tier reports a full progress ratio and no next tier.
 *
 * @example
 * userTier(75).tier.key === "contributor";
 * userTier(75).nextTier?.key === "adventurer";
 */
export function userTier(totalPoints: number): UserTierResult {
  const rawPoints = userTierInputSchema.parse(totalPoints);
  const effectivePoints = Math.max(0, rawPoints);

  let currentIndex = 0;
  for (let index = 1; index < USER_TIERS.length; index += 1) {
    const candidate = USER_TIERS[index];
    if (candidate && effectivePoints >= candidate.minPoints) {
      currentIndex = index;
    }
  }

  const current = USER_TIERS[currentIndex] ?? USER_TIERS[0];
  const next = currentIndex + 1 < USER_TIERS.length ? USER_TIERS[currentIndex + 1] : undefined;
  const tier = toTierInfo(current);
  const reasons: string[] = [];

  if (rawPoints < 0) {
    reasons.push(`Negative total points (${rawPoints}) are treated as 0.`);
  }
  reasons.push(
    `Total points ${effectivePoints} place the user in ${current.name} (${current.minPoints}+ points).`,
  );

  const pointsIntoCurrentTier = effectivePoints - current.minPoints;

  if (next === undefined) {
    reasons.push(`Top tier reached: no next tier above ${current.name}.`);
    return {
      tier,
      totalPoints: effectivePoints,
      nextTier: null,
      progress: {
        pointsIntoCurrentTier,
        tierSpanPoints: null,
        pointsToNextTier: null,
        ratio: USER_TIER_TOP_PROGRESS_RATIO,
      },
      reasons,
    };
  }

  const tierSpanPoints = next.minPoints - current.minPoints;
  const pointsToNextTier = next.minPoints - effectivePoints;
  const ratio = pointsIntoCurrentTier / tierSpanPoints;
  reasons.push(
    `Next tier: ${next.name} at ${next.minPoints} points (${pointsToNextTier} to go, ${pointsIntoCurrentTier}/${tierSpanPoints} through ${current.name}).`,
  );

  return {
    tier,
    totalPoints: effectivePoints,
    nextTier: toTierInfo(next),
    progress: {
      pointsIntoCurrentTier,
      tierSpanPoints,
      pointsToNextTier,
      ratio,
    },
    reasons,
  };
}
