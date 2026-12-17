import { z } from "zod";

/** The three difficulty tiers used by the ledger and the UI. */
export const DIFFICULTY_TIERS = ["easy", "medium", "hard"] as const;
export type DifficultyTier = (typeof DIFFICULTY_TIERS)[number];
export const difficultyTierSchema = z.enum(DIFFICULTY_TIERS);

/** How an issue's tier was decided. Manual overrides always win. */
export const DIFFICULTY_SOURCES = ["manual", "label", "heuristic"] as const;
export type DifficultySource = (typeof DIFFICULTY_SOURCES)[number];
export const difficultySourceSchema = z.enum(DIFFICULTY_SOURCES);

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
