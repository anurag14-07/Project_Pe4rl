import { z } from "zod";
import { RATING_MAX, RATING_MIN, RATING_STEP } from "./constants";

/** How an issue's rating was decided. `calibrated` is reserved for a future outcome-based step. */
export const RATING_SOURCES = ["heuristic", "label", "manual", "ai", "calibrated"] as const;
export type RatingSource = (typeof RATING_SOURCES)[number];
export const ratingSourceSchema = z.enum(RATING_SOURCES);

/** Sources `classifyIssue` can produce; AI ratings are merged by `finalRating`. */
export const CLASSIFY_RATING_SOURCES = ["manual", "label", "heuristic"] as const;
export type ClassifySource = (typeof CLASSIFY_RATING_SOURCES)[number];

/** Stable keys for the named user tiers. */
export const TIER_KEYS = ["novice", "contributor", "adventurer", "veteran", "legend"] as const;
export type TierKey = (typeof TIER_KEYS)[number];

/** Shape of a tier entry in constants.ts and of the tier returned by userTier. */
export interface TierDefinition {
  key: TierKey;
  name: string;
  minPoints: number;
  colorToken: string;
}

/** Causes that can justify reversing a previous award. */
export const REVERSAL_CAUSES = ["reverted", "force_closed"] as const;
export type ReversalCause = (typeof REVERSAL_CAUSES)[number];

/** Points ledger reasons that can be reversed (a reversal itself cannot be reversed again). */
export const REVERSIBLE_POINT_REASONS = ["merged_pr", "bonus", "adjustment"] as const;
export type ReversiblePointReason = (typeof REVERSIBLE_POINT_REASONS)[number];

/** Valid issue rating: 500..2500 in steps of 10. */
export const ratingSchema = z
  .number()
  .int()
  .min(RATING_MIN)
  .max(RATING_MAX)
  .refine((value) => value % RATING_STEP === 0, {
    message: `Rating must be a multiple of ${RATING_STEP}`,
  });

/**
 * Shared zod primitives. `z.number().int()` rejects unsafe integers, so every
 * externally supplied count stays exactly representable in JSON and SQL.
 */
export const nonNegativeIntegerSchema = z.number().int().min(0);
export const integerSchema = z.number().int();
export const nonNegativeNumberSchema = z.number().min(0);
export const epochMillisecondsSchema = z.number().int();
export const loginSchema = z.string().trim().min(1);
export const nonEmptyTextSchema = z.string().trim().min(1);
