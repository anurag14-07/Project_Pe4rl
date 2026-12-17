import { z } from "zod";
import {
  AWARD_BLOCK_CODES,
  DEFAULT_MONTHLY_REPO_CAP_POINTS,
  LOW_DIFF_MAX_POINTS,
  MIN_CHANGED_LINES_FOR_FULL_POINTS,
  MIN_REPO_AGE_DAYS,
  MIN_REPO_STARS,
  POINTS_BY_TIER,
  TESTS_MULTIPLIER_DENOMINATOR,
  TESTS_MULTIPLIER_NUMERATOR,
} from "./constants";
import {
  type DifficultyTier,
  difficultyTierSchema,
  integerSchema,
  loginSchema,
  nonNegativeIntegerSchema,
  nonNegativeNumberSchema,
} from "./types";

export const basePointsInputSchema = difficultyTierSchema;

/**
 * Base points for a difficulty tier, frozen onto a claim at claim time.
 *
 * @example
 * basePoints("medium") === 30;
 */
export function basePoints(tier: DifficultyTier): number {
  const parsedTier = basePointsInputSchema.parse(tier);
  return POINTS_BY_TIER[parsedTier];
}

export const awardForMergedPrInputSchema = z.object({
  pointsAtClaim: nonNegativeIntegerSchema,
  prAdditions: nonNegativeIntegerSchema,
  prDeletions: nonNegativeIntegerSchema,
  touchesTests: z.boolean(),
  prAuthor: loginSchema,
  repoOwner: loginSchema,
  mergedBy: loginSchema,
  repoMaintainers: z.array(loginSchema),
  repoStars: nonNegativeIntegerSchema,
  repoAgeDays: nonNegativeNumberSchema,
  userMonthlyPointsInRepo: integerSchema,
  monthlyRepoCap: nonNegativeIntegerSchema.nullish(),
});

export type AwardForMergedPrInput = z.infer<typeof awardForMergedPrInputSchema>;
export type AwardBlockCode = (typeof AWARD_BLOCK_CODES)[keyof typeof AWARD_BLOCK_CODES];

export interface AwardBlocked {
  code: AwardBlockCode;
  message: string;
}

export interface AwardForMergedPrResult {
  points: number;
  reasons: string[];
  blocked?: AwardBlocked;
}

function normalizeLogin(login: string): string {
  return login.trim().toLowerCase();
}

/**
 * Decide the points for a merged PR that closes a claimed issue.
 *
 * Blocks (in order) when the author is the repository owner or a listed
 * maintainer, the author merged their own PR, the repository is too young or
 * too small, or the per-user-per-repository monthly cap is exhausted. Blocked
 * awards return zero points plus a machine-readable `blocked.code` for ledger
 * metadata. A wide diff starts from the frozen claim points, a diff under five
 * changed lines is capped at ten points, touching tests applies a 6/5 integer
 * multiplier, and the monthly cap clamps any partial award to its remainder.
 *
 * @example
 * awardForMergedPr({
 *   pointsAtClaim: 30,
 *   prAdditions: 12,
 *   prDeletions: 3,
 *   touchesTests: true,
 *   prAuthor: "alice",
 *   repoOwner: "osquest",
 *   mergedBy: "maintainer",
 *   repoMaintainers: ["maintainer"],
 *   repoStars: 500,
 *   repoAgeDays: 400,
 *   userMonthlyPointsInRepo: 0,
 *   monthlyRepoCap: 300,
 * }).points === 36;
 */
export function awardForMergedPr(input: AwardForMergedPrInput): AwardForMergedPrResult {
  const parsed = awardForMergedPrInputSchema.parse(input);

  const author = normalizeLogin(parsed.prAuthor);
  const owner = normalizeLogin(parsed.repoOwner);
  const merger = normalizeLogin(parsed.mergedBy);
  const maintainers = new Set(parsed.repoMaintainers.map(normalizeLogin));

  if (author === owner) {
    return {
      points: 0,
      reasons: [`PR author "${parsed.prAuthor}" is the repository owner "${parsed.repoOwner}".`],
      blocked: {
        code: AWARD_BLOCK_CODES.AUTHOR_IS_OWNER,
        message: "PR author is the repository owner.",
      },
    };
  }

  if (maintainers.has(author)) {
    return {
      points: 0,
      reasons: [`PR author "${parsed.prAuthor}" is a listed repository maintainer.`],
      blocked: {
        code: AWARD_BLOCK_CODES.AUTHOR_IS_MAINTAINER,
        message: "PR author is a listed repository maintainer.",
      },
    };
  }

  if (merger === author) {
    return {
      points: 0,
      reasons: [`PR author "${parsed.prAuthor}" merged their own PR.`],
      blocked: {
        code: AWARD_BLOCK_CODES.SELF_MERGED,
        message: "PR author merged their own pull request.",
      },
    };
  }

  if (parsed.repoAgeDays < MIN_REPO_AGE_DAYS) {
    return {
      points: 0,
      reasons: [
        `Repository age ${parsed.repoAgeDays} days is below the minimum ${MIN_REPO_AGE_DAYS} days.`,
      ],
      blocked: {
        code: AWARD_BLOCK_CODES.REPO_TOO_YOUNG,
        message: `Repository is younger than ${MIN_REPO_AGE_DAYS} days.`,
      },
    };
  }

  if (parsed.repoStars < MIN_REPO_STARS) {
    return {
      points: 0,
      reasons: [
        `Repository has ${parsed.repoStars} stars, below the minimum ${MIN_REPO_STARS} stars.`,
      ],
      blocked: {
        code: AWARD_BLOCK_CODES.REPO_TOO_SMALL,
        message: `Repository has fewer than ${MIN_REPO_STARS} stars.`,
      },
    };
  }

  const reasons: string[] = [`Frozen claim award starts at ${parsed.pointsAtClaim} points.`];
  let points = parsed.pointsAtClaim;

  const changedLines = parsed.prAdditions + parsed.prDeletions;
  if (changedLines < MIN_CHANGED_LINES_FOR_FULL_POINTS) {
    const before = points;
    points = Math.min(points, LOW_DIFF_MAX_POINTS);
    reasons.push(
      `Changed lines ${changedLines} < ${MIN_CHANGED_LINES_FOR_FULL_POINTS}: low-diff cap ${LOW_DIFF_MAX_POINTS} applied (${before} -> ${points}).`,
    );
  }

  if (parsed.touchesTests) {
    const before = points;
    points = Math.floor((points * TESTS_MULTIPLIER_NUMERATOR) / TESTS_MULTIPLIER_DENOMINATOR);
    reasons.push(
      `Tests touched: multiplier ${TESTS_MULTIPLIER_NUMERATOR}/${TESTS_MULTIPLIER_DENOMINATOR} applied (${before} -> ${points}).`,
    );
  }

  const rawUsed = parsed.userMonthlyPointsInRepo;
  const used = Math.max(0, rawUsed);
  if (rawUsed < 0) {
    reasons.push(`Monthly usage ${rawUsed} is negative; treated as 0.`);
  }

  const monthlyCap = parsed.monthlyRepoCap ?? DEFAULT_MONTHLY_REPO_CAP_POINTS;
  const remaining = Math.max(0, monthlyCap - used);
  reasons.push(
    `Monthly cap ${monthlyCap} for this user and repository: ${used} used, ${remaining} remaining.`,
  );

  if (remaining === 0) {
    reasons.push(
      `Monthly points cap of ${monthlyCap} for this user and repository has been reached.`,
    );
    return {
      points: 0,
      reasons,
      blocked: {
        code: AWARD_BLOCK_CODES.MONTHLY_REPO_CAP_REACHED,
        message: `Monthly points cap of ${monthlyCap} has been reached.`,
      },
    };
  }

  if (points > remaining) {
    const before = points;
    points = remaining;
    reasons.push(`Monthly cap clamped the award (${before} -> ${points}).`);
  }

  reasons.push(`Awarded ${points} points.`);
  return { points, reasons };
}
