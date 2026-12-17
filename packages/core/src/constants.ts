import type { TierDefinition } from "./types";

/**
 * All tunable numbers and policy data for the rule engine live here with a
 * comment explaining why. Functions import these constants instead of
 * embedding values so a policy change is a single reviewable edit.
 */

// ---------------------------------------------------------------------------
// Time arithmetic
// ---------------------------------------------------------------------------

/** Milliseconds in one hour; used with explicit epoch-millisecond inputs. */
export const MS_PER_HOUR = 3_600_000;
/** Hours in a UTC day; calendar arithmetic is timezone-agnostic. */
export const HOURS_PER_DAY = 24;
/** Milliseconds in one UTC day. */
export const MS_PER_DAY = HOURS_PER_DAY * MS_PER_HOUR;
/** Days in a calendar week; streaks use Monday-start UTC weeks. */
export const DAYS_PER_WEEK = 7;
/** Milliseconds in one UTC week. */
export const MS_PER_WEEK = DAYS_PER_WEEK * MS_PER_DAY;
/**
 * 1970-01-01 was a Thursday, three days after Monday 1969-12-29. Adding three
 * days before dividing by seven aligns integer day numbers to Monday weeks.
 */
export const UTC_WEEK_EPOCH_OFFSET_DAYS = 3;

// ---------------------------------------------------------------------------
// Issue rating and difficulty classification
// ---------------------------------------------------------------------------

/** Lowest valid issue rating. Ratings are always multiples of RATING_STEP. */
export const RATING_MIN = 100;
/** Highest valid issue rating. */
export const RATING_MAX = 3000;
/** Ratings move in steps of 100 so points are always whole numbers. */
export const RATING_STEP = 100;

/**
 * Difficulty tiers are derived from rating bands. The step of 100 means there
 * is no rating between 800 and 900 or between 1600 and 1700.
 */
export const RATING_BANDS: Readonly<
  Record<"easy" | "medium" | "hard", Readonly<{ min: number; max: number }>>
> = Object.freeze({
  easy: Object.freeze({ min: RATING_MIN, max: 800 }),
  medium: Object.freeze({ min: 900, max: 1600 }),
  hard: Object.freeze({ min: 1700, max: RATING_MAX }),
});

/**
 * Heuristic score anchors. The current signals produce integer scores 0-4;
 * out-of-range scores clamp to the nearest anchor so future language weights
 * cannot invent an undocumented rating.
 */
export const RATING_BY_HEURISTIC_SCORE: readonly number[] = Object.freeze([
  500, 800, 1300, 1800, 2200,
]);

/** Strong easy labels set this rating. */
export const EASY_LABEL_RATING = 600;
/** Strong hard labels set this rating and win when easy labels are also present. */
export const HARD_LABEL_RATING = 2000;

/** An AI rating may move at most this far from the heuristic baseline. */
export const AI_RATING_MAX_DELTA = 400;

/**
 * Strong label signals, stored as lowercase display names. Labels are trimmed,
 * lowercased and matched exactly so this data can be extended per repository
 * without changing classification code. Hard signals win when both appear.
 */
export const DIFFICULTY_LABEL_SIGNALS: Readonly<Record<"easy" | "hard", readonly string[]>> = {
  easy: ["beginner", "good first issue", "easy", "starter"],
  hard: ["hard", "complex", "architecture", "security", "performance"],
};

/** At or above this many comments an issue is treated as more complex. */
export const DIFFICULTY_COMMENTS_THRESHOLD = 10;
/** Score added when an issue reaches the comments threshold. */
export const DIFFICULTY_COMMENTS_WEIGHT = 1;

/** At or above this age (days) an issue is treated as longer-lived and harder. */
export const DIFFICULTY_AGE_THRESHOLD_DAYS = 180;
/** Score added when an issue reaches the age threshold. */
export const DIFFICULTY_AGE_WEIGHT = 1;

/** Bodies shorter than this many characters are considered vague. */
export const DIFFICULTY_VAGUE_BODY_MAX_LENGTH = 100;
/** Score added for a vague (short) body. */
export const DIFFICULTY_VAGUE_BODY_WEIGHT = 1;

/** At or above this many mentioned files the scope is considered broad. */
export const DIFFICULTY_MANY_FILES_THRESHOLD = 3;
/** Score added when the mentioned-files threshold is reached. */
export const DIFFICULTY_MANY_FILES_WEIGHT = 1;

/**
 * Optional per-language score adjustments. Intentionally empty in v1: difficulty
 * is language-neutral until real data justifies language-specific weights.
 */
export const DIFFICULTY_LANGUAGE_WEIGHTS: Readonly<Record<string, number>> = Object.freeze({});
/** Adjustment applied when a language has no explicit entry in the weights map. */
export const DIFFICULTY_LANGUAGE_ADJUSTMENT_DEFAULT = 0;

// ---------------------------------------------------------------------------
// Points and awards
// ---------------------------------------------------------------------------

/** Points are one tenth of the frozen issue rating (rating 600 -> 60 points). */
export const RATING_POINTS_DIVISOR = 10;

/** A PR changing fewer than five lines is a trivial diff and gets reduced points. */
export const MIN_CHANGED_LINES_FOR_FULL_POINTS = 5;
/**
 * Maximum award for a diff under the trivial-diff threshold. Four times the old
 * cap keeps it at one third of the 120-point medium anchor after the 4x rescale.
 */
export const LOW_DIFF_MAX_POINTS = 40;

/** Integer numerator for the 1.2x tests-touched multiplier (6/5 = 1.2). */
export const TESTS_MULTIPLIER_NUMERATOR = 6;
/** Integer denominator for the 1.2x tests-touched multiplier (6/5 = 1.2). */
export const TESTS_MULTIPLIER_DENOMINATOR = 5;

/** Repositories younger than this many days cannot award points. */
export const MIN_REPO_AGE_DAYS = 14;
/** Repositories with fewer than this many stars cannot award points. */
export const MIN_REPO_STARS = 10;

/**
 * Default per-user-per-repository monthly points cap when the caller omits it.
 * Four times the old 300 cap preserves roughly ten medium awards per month.
 */
export const DEFAULT_MONTHLY_REPO_CAP_POINTS = 1200;

/** Machine-readable block codes stored in point_events.meta when no award is made. */
export const AWARD_BLOCK_CODES = {
  AUTHOR_IS_OWNER: "AUTHOR_IS_OWNER",
  AUTHOR_IS_MAINTAINER: "AUTHOR_IS_MAINTAINER",
  SELF_MERGED: "SELF_MERGED",
  REPO_TOO_YOUNG: "REPO_TOO_YOUNG",
  REPO_TOO_SMALL: "REPO_TOO_SMALL",
  MONTHLY_REPO_CAP_REACHED: "MONTHLY_REPO_CAP_REACHED",
} as const;

// ---------------------------------------------------------------------------
// Reversal
// ---------------------------------------------------------------------------

/** Ledger reason used for negative reversal rows. */
export const REVERSAL_LEDGER_REASON = "revert" as const;
/** Reversals are always negative; zero stays zero to avoid producing `-0`. */
export const REVERSAL_SIGN = -1;

// ---------------------------------------------------------------------------
// Trending score
// ---------------------------------------------------------------------------

/** Weight applied to stars gained in the last seven days. */
export const TRENDING_STAR_WEIGHT = 1;
/** Forks gained in the last seven days contribute half as much as stars. */
export const TRENDING_FORK_WEIGHT = 0.5;
/** Additive beginner-friendliness boost per open good-first-issue. */
export const TRENDING_BEGINNER_BOOST_PER_ISSUE = 0.05;
/** Cap the beginner-friendliness boost at 25%, regardless of issue count. */
export const TRENDING_BEGINNER_BOOST_CAP = 0.25;
/** Hacker-News-style decay exponent applied to the age denominator. */
export const TRENDING_DECAY_GRAVITY = 0.5;
/** Age is measured in 30-day months inside the decay denominator. */
export const TRENDING_AGE_UNIT_DAYS = 30;
/** Added to the age term so a brand-new repo never divides by zero. */
export const TRENDING_AGE_OFFSET_DAYS = 2;
/** Decimal places kept by the score, matching repos.trending_score numeric(14,4). */
export const TRENDING_SCORE_DECIMALS = 4;
/** Base of decimal rounding (10^4 for four decimal places). */
export const TRENDING_ROUNDING_BASE = 10;
/** Multiplier used by round4: 10 ** TRENDING_SCORE_DECIMALS. */
export const TRENDING_ROUNDING_FACTOR = TRENDING_ROUNDING_BASE ** TRENDING_SCORE_DECIMALS;

// ---------------------------------------------------------------------------
// User tiers
// ---------------------------------------------------------------------------

/** Rank thresholds, display names and color tokens, ordered from lowest to highest. */
export const USER_TIERS = [
  { key: "novice", name: "Novice", minPoints: 0, colorToken: "tier-novice" },
  { key: "contributor", name: "Contributor", minPoints: 200, colorToken: "tier-contributor" },
  { key: "adventurer", name: "Adventurer", minPoints: 800, colorToken: "tier-adventurer" },
  { key: "veteran", name: "Veteran", minPoints: 2400, colorToken: "tier-veteran" },
  { key: "legend", name: "Legend", minPoints: 6000, colorToken: "tier-legend" },
] as const satisfies readonly TierDefinition[];

/** Progress ratio shown for users already in the highest tier. */
export const USER_TIER_TOP_PROGRESS_RATIO = 1;

// ---------------------------------------------------------------------------
// Anti-abuse detection
// ---------------------------------------------------------------------------

/** Both directions of a pair must have at least this many merges to be flagged. */
export const RECIPROCAL_MIN_MERGES_PER_DIRECTION = 2;
/** Rolling lookback window for abnormal merge rates, in hours. */
export const BURST_WINDOW_HOURS = 24;
/** Rolling burst window converted to milliseconds for epoch comparisons. */
export const BURST_WINDOW_MS = BURST_WINDOW_HOURS * MS_PER_HOUR;
/** A user with this many merges in the rolling window is flagged for burst farming. */
export const BURST_FLAG_MERGE_COUNT = 5;

// ---------------------------------------------------------------------------
// Weekly streaks
// ---------------------------------------------------------------------------

/**
 * The current streak survives the in-progress current UTC week without activity
 * when the previous week was active. It only resets after a full empty week.
 */
export const STREAK_GRACE_WEEKS = 1;
