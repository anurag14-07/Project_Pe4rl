import { z } from "zod";
import {
  TRENDING_AGE_OFFSET_DAYS,
  TRENDING_AGE_UNIT_DAYS,
  TRENDING_BEGINNER_BOOST_CAP,
  TRENDING_BEGINNER_BOOST_PER_ISSUE,
  TRENDING_DECAY_GRAVITY,
  TRENDING_FORK_WEIGHT,
  TRENDING_ROUNDING_FACTOR,
  TRENDING_STAR_WEIGHT,
} from "./constants";
import { nonNegativeIntegerSchema, nonNegativeNumberSchema } from "./types";

export const trendingScoreInputSchema = z.object({
  starsGained7d: nonNegativeIntegerSchema,
  forksGained7d: nonNegativeIntegerSchema,
  goodFirstIssueCount: nonNegativeIntegerSchema,
  ageDays: nonNegativeNumberSchema,
});

export type TrendingScoreInput = z.infer<typeof trendingScoreInputSchema>;

export interface TrendingScoreResult {
  score: number;
  reasons: string[];
}

/**
 * Compute the catalog trending score for a repository.
 *
 * momentum = log1p(starsGained7d * 1 + forksGained7d * 0.5)
 * beginnerBoost = min(goodFirstIssueCount * 0.05, 0.25)
 * score = round4(momentum * (1 + beginnerBoost) / (ageDays / 30 + 2) ^ 0.5)
 *
 * More stars gained in the last seven days can never lower the score. The
 * result is rounded to four decimals to match the numeric(14,4) column.
 *
 * @example
 * trendingScore({
 *   starsGained7d: 0,
 *   forksGained7d: 0,
 *   goodFirstIssueCount: 5,
 *   ageDays: 30,
 * }).score === 0;
 */
export function trendingScore(input: TrendingScoreInput): TrendingScoreResult {
  const parsed = trendingScoreInputSchema.parse(input);

  const weightedWeekly =
    parsed.starsGained7d * TRENDING_STAR_WEIGHT + parsed.forksGained7d * TRENDING_FORK_WEIGHT;
  const momentum = Math.log1p(weightedWeekly);
  const beginnerBoost = Math.min(
    parsed.goodFirstIssueCount * TRENDING_BEGINNER_BOOST_PER_ISSUE,
    TRENDING_BEGINNER_BOOST_CAP,
  );
  const decay =
    (parsed.ageDays / TRENDING_AGE_UNIT_DAYS + TRENDING_AGE_OFFSET_DAYS) ** TRENDING_DECAY_GRAVITY;
  const rawScore = (momentum * (1 + beginnerBoost)) / decay;
  const score = Math.round(rawScore * TRENDING_ROUNDING_FACTOR) / TRENDING_ROUNDING_FACTOR;

  return {
    score,
    reasons: [
      `Weekly momentum: log1p(${parsed.starsGained7d} * ${TRENDING_STAR_WEIGHT} + ${parsed.forksGained7d} * ${TRENDING_FORK_WEIGHT}) = ${momentum}.`,
      `Beginner boost: min(${parsed.goodFirstIssueCount} * ${TRENDING_BEGINNER_BOOST_PER_ISSUE}, ${TRENDING_BEGINNER_BOOST_CAP}) = ${beginnerBoost}.`,
      `Age decay: (${parsed.ageDays} / ${TRENDING_AGE_UNIT_DAYS} + ${TRENDING_AGE_OFFSET_DAYS}) ^ ${TRENDING_DECAY_GRAVITY} = ${decay}.`,
      `Trending score: round4(${momentum} * (1 + ${beginnerBoost}) / ${decay}) = ${score}.`,
    ],
  };
}
