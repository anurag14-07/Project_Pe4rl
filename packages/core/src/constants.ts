import type { MilestoneDefinition } from "./types";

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
// Issue rating classification
// ---------------------------------------------------------------------------

/** Lowest valid issue rating. Ratings are always multiples of RATING_STEP. */
export const RATING_MIN = 500;
/** Highest valid issue rating. */
export const RATING_MAX = 2500;
/** Ratings move in steps of 10 so points are always whole numbers. */
export const RATING_STEP = 10;

/**
 * Rating-range filter options: keys are URL values, bounds are inclusive
 * rating integers (a max of 700 with a min of 701 leaves no gap because
 * ratings are multiples of 10).
 */
export const RATING_RANGES = [
  { key: "500-700", label: "500-700", min: RATING_MIN, max: 700 },
  { key: "701-1000", label: "701-1000", min: 701, max: 1000 },
  { key: "1001-1300", label: "1001-1300", min: 1001, max: 1300 },
  { key: "1301-1600", label: "1301-1600", min: 1301, max: 1600 },
  { key: "1601-2000", label: "1601-2000", min: 1601, max: 2000 },
  { key: "2001-2500", label: "2001-2500", min: 2001, max: RATING_MAX },
] as const;
export type RatingRangeKey = (typeof RATING_RANGES)[number]["key"];

/** Maximum length of the AI rater's reason sentence, stored in rating_reasons. */
export const AI_RATING_REASON_MAX_LENGTH = 200;

/**
 * Heuristic score bounds. The anchor table below has one entry for every
 * integer score from -1 through 4; out-of-range scores clamp to the nearest
 * anchor so extra signals cannot invent an undocumented rating.
 */
export const HEURISTIC_SCORE_MIN = -1;
export const HEURISTIC_SCORE_MAX = 4;

/**
 * Heuristic score anchors indexed from HEURISTIC_SCORE_MIN. Score -1 is the
 * trivial bottom level (500), score 0 is the neutral baseline (700), and
 * score 4 is the highest score the heuristic may award (2000).
 */
export const RATING_BY_HEURISTIC_SCORE: readonly number[] = Object.freeze([
  500, 700, 1000, 1300, 1600, 2000,
]);

/** Strong easy labels set this rating. */
export const EASY_LABEL_RATING = 600;
/** Strong hard labels set this rating and win when easy labels are also present. */
export const HARD_LABEL_RATING = 2000;

/**
 * Strong label signals, stored as lowercase display names. Labels are trimmed,
 * lowercased and matched exactly so this data can be extended per repository
 * without changing classification code. Hard signals win when both appear.
 */
export const DIFFICULTY_LABEL_SIGNALS: Readonly<Record<"easy" | "hard", readonly string[]>> = {
  easy: ["beginner", "good first issue", "easy", "starter"],
  hard: ["hard", "complex", "architecture", "security", "performance"],
};

/**
 * Docs labels only influence the heuristic path. A strong easy or hard label
 * still decides the rating using the unchanged precedence rules.
 */
export const DIFFICULTY_DOCS_LABELS: readonly string[] = Object.freeze(["docs", "documentation"]);

/** Enhancement-style labels add one heuristic point; they never set source "label". */
export const DIFFICULTY_FEATURE_LABELS: readonly string[] = Object.freeze([
  "enhancement",
  "feature",
  "feature request",
]);

/**
 * Title terms that signal a trivial change. Each term matches at a word
 * boundary, case-insensitively, plus its plain plural and -ed forms only
 * (for example link, links, linked, but never linking or hyperlink).
 */
export const DIFFICULTY_TRIVIAL_TITLE_KEYWORDS: readonly string[] = Object.freeze([
  "typo",
  "spelling",
  "readme",
  "docs",
  "documentation",
  "comment",
  "rename",
  "bump",
  "link",
  "grammar",
]);

/** Additive score for a trivial title keyword or docs label. */
export const DIFFICULTY_TRIVIAL_WEIGHT = -1;

/** Additive score for each enhancement/feature label family hit (one point total). */
export const DIFFICULTY_FEATURE_LABEL_WEIGHT = 1;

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
/** Score added for a vague (short) body. Suppressed when the trivial signal fires. */
export const DIFFICULTY_VAGUE_BODY_WEIGHT = 1;

/** At or above this length an issue body is considered detailed. */
export const DIFFICULTY_LONG_BODY_MIN_LENGTH = 1500;
/** Score added when the body reaches the detailed length threshold. */
export const DIFFICULTY_LONG_BODY_WEIGHT = 1;

/** At least this many complete fenced code blocks signal a more involved issue. */
export const DIFFICULTY_CODE_BLOCK_MIN_COUNT = 2;
/** Minimum marker length for a Markdown code fence (``` or ~~~). */
export const DIFFICULTY_CODE_FENCE_MIN_LENGTH = 3;
/** Stack-trace frame lines needed before a body counts as a stack trace. */
export const DIFFICULTY_STACK_TRACE_MIN_FRAMES = 2;
/** Score added for a stack trace or enough complete fenced code blocks. */
export const DIFFICULTY_TRACE_OR_CODE_WEIGHT = 1;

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

// ---------------------------------------------------------------------------
// Submissions and manual difficulty hints
// ---------------------------------------------------------------------------

/** Minimum pitch length (characters) explaining why a repository should be listed. */
export const SUBMISSION_PITCH_MIN_LENGTH = 50;
/** Maximum pitch length (characters); keeps the review page compact. */
export const SUBMISSION_PITCH_MAX_LENGTH = 1500;
/** Maximum pending submissions one user may hold at once. */
export const MAX_PENDING_SUBMISSIONS_PER_USER = 3;
/** Maximum submissions one user may create per rolling 24 hours. */
export const MAX_DAILY_SUBMISSIONS_PER_USER = 10;
/** A repo must have at least this many open issues to pass auto-gates. */
export const MIN_SUBMISSION_OPEN_ISSUES = 3;
/** A repo must have been pushed to within this many days to pass auto-gates. */
export const SUBMISSION_PUSH_WINDOW_DAYS = 365;
/** Push recency window converted to milliseconds for epoch comparisons. */
export const SUBMISSION_PUSH_WINDOW_MS = SUBMISSION_PUSH_WINDOW_DAYS * MS_PER_DAY;
/** Maximum characters of README text stored on a submission fact snapshot. */
export const SUBMISSION_README_EXCERPT_MAX_LENGTH = 2000;
/** Project name: short display label shown in the My repo form (2-80 chars). */
export const SUBMISSION_PROJECT_NAME_MIN_LENGTH = 2;
export const SUBMISSION_PROJECT_NAME_MAX_LENGTH = 80;
/** "What you want from MUGEN": support request text (10-1000 chars). */
export const SUBMISSION_WANTED_SUPPORT_MIN_LENGTH = 10;
export const SUBMISSION_WANTED_SUPPORT_MAX_LENGTH = 1000;
/** Admin decision message sent to the submitter as an in-app notification. */
export const SUBMISSION_DECISION_MESSAGE_MIN_LENGTH = 5;
export const SUBMISSION_DECISION_MESSAGE_MAX_LENGTH = 2000;

// ---------------------------------------------------------------------------
// Admin in-app messages
// ---------------------------------------------------------------------------

/** Minimum/maximum body length for an admin broadcast or direct message. */
export const ADMIN_MESSAGE_MIN_LENGTH = 5;
export const ADMIN_MESSAGE_MAX_LENGTH = 2000;
/** Admin message list page size. */
export const ADMIN_MESSAGES_PAGE_SIZE = 20;

/**
 * Optional manual difficulty tweak picked by the curator on approval, applied
 * by the worker to the first issues synced for that repository. Kept as a
 * small fixed table so the UI, review persistence and sync-issues agree.
 */
export const MANUAL_DIFFICULTY_RATINGS: Readonly<Record<"easy" | "medium" | "hard", number>> =
  Object.freeze({ easy: 600, medium: 1000, hard: 2000 });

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
/** Merged claims within this many days are re-checked daily by detect-reversals. */
export const REVERSAL_RECHECK_DAYS = 60;
/** Reversal re-check window converted to milliseconds for epoch comparisons. */
export const REVERSAL_RECHECK_MS = REVERSAL_RECHECK_DAYS * MS_PER_DAY;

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
// Claims and milestones
// ---------------------------------------------------------------------------

/** A user may hold at most this many active claims at once. */
export const MAX_ACTIVE_CLAIMS_PER_USER = 5;

/**
 * A fresh issue whose rating is still provisional (heuristic/label while AI
 * rating is enabled) becomes claimable once this many hours have passed since
 * it was first synced, so an AI outage cannot freeze all claims forever.
 */
export const PROVISIONAL_GRACE_HOURS = 24;

/** Provisional grace period converted to milliseconds for epoch comparisons. */
export const PROVISIONAL_GRACE_MS = PROVISIONAL_GRACE_HOURS * MS_PER_HOUR;

/**
 * Active claims without a linked merged PR expire after this many days. The
 * worker's hourly expire-claims job uses the same number via CLAIM_EXPIRY_MS.
 */
export const CLAIM_EXPIRY_DAYS = 30;

/** Claim expiry window converted to milliseconds for epoch comparisons. */
export const CLAIM_EXPIRY_MS = CLAIM_EXPIRY_DAYS * MS_PER_DAY;

/**
 * Users with a claim created within this many hours are checked by the
 * verify-claims fast lane every 2 minutes instead of the 10-minute batch.
 */
export const CLAIM_FAST_LANE_HOURS = 24;

/** Fast-lane recency window converted to milliseconds for epoch comparisons. */
export const CLAIM_FAST_LANE_MS = CLAIM_FAST_LANE_HOURS * MS_PER_HOUR;

/**
 * AI ratings with confidence strictly below this threshold are stored with
 * `rating_state = 'manual_review'` instead of `'rated'`; they are hidden from
 * public pages and cannot be claimed until an admin/rater resolves them.
 */
export const AI_RATING_MANUAL_REVIEW_CONFIDENCE = 0.35;

/** Ordered milestone ladder; thresholds are inclusive minimum points. */
export const MILESTONES = [
  {
    points: 50,
    name: "Awakened",
    caption: "Your first spark. The orb is alive.",
    rewardNote: null,
  },
  {
    points: 200,
    name: "Kindled",
    caption: "Real code in real projects. Keep going.",
    rewardNote: null,
  },
  {
    points: 500,
    name: "Blazing",
    caption: "Maintainers are starting to notice you.",
    rewardNote: null,
  },
  {
    points: 1000,
    name: "Radiant",
    caption: "Something is on its way to you.",
    rewardNote: null,
  },
  {
    points: 2000,
    name: "Brilliant",
    caption: "Something interesting is waiting for you.",
    rewardNote: null,
  },
  {
    points: 4000,
    name: "Luminary",
    caption: "You're lighting the way for others.",
    rewardNote: null,
  },
  {
    points: 7500,
    name: "Starforged",
    caption: "A name worth remembering. The hall of fame is calling.",
    rewardNote: null,
  },
  {
    points: 12000,
    name: "Celestial",
    caption: "Few get this far.",
    rewardNote: null,
  },
  {
    points: 20000,
    name: "Legend",
    caption: "The orb burns like a star.",
    rewardNote: null,
  },
] as const satisfies readonly MilestoneDefinition[];

// ---------------------------------------------------------------------------
// Anti-abuse detection
// ---------------------------------------------------------------------------

/** Both directions of a pair must have at least this many merges to be flagged. */
export const RECIPROCAL_MIN_MERGES_PER_DIRECTION = 2;
/** Lookback window for reciprocal merge-pair detection, in days. */
export const RECIPROCAL_LOOKBACK_DAYS = 90;
/** Reciprocal lookback converted to milliseconds for epoch comparisons. */
export const RECIPROCAL_LOOKBACK_MS = RECIPROCAL_LOOKBACK_DAYS * MS_PER_DAY;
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

// ---------------------------------------------------------------------------
// Decorations (Part 09)
// ---------------------------------------------------------------------------

/** Merge-count badge thresholds (counted from merged PR ledger awards). */
export const DECORATION_FIVE_MERGES = 5;
/** Higher merge-count badge threshold. */
export const DECORATION_TEN_MERGES = 10;
/** Weekly streak badge threshold (best UTC-week run among merged awards). */
export const DECORATION_WEEKLY_STREAK_4 = 4;
/** Higher weekly streak badge threshold. */
export const DECORATION_WEEKLY_STREAK_12 = 12;
/** Distinct repo languages required for the polyglot badge. */
export const DECORATION_POLYGLOT_LANGUAGES = 5;
/**
 * `helped_small_repo` requires a merged claim in a repo strictly below this
 * many stars ("under 100 stars").
 */
export const DECORATION_HELPED_SMALL_REPO_MAX_STARS = 100;
/** Hard issues required for `hard_hitter` (issues at or above the hard band). */
export const DECORATION_HARD_HITTER_MERGES = 3;
/**
 * Issues rated at or above this value count as hard for `hard_hitter`.
 * Mirrors the documented derived hard band start (1700) on the 500-2500 scale.
 */
export const DECORATION_HARD_RATING_MIN = 1700;
/** `early_bird` window: the merge must land in the repo's first N listed days. */
export const DECORATION_EARLY_BIRD_DAYS = 100;
/** Early-bird window in milliseconds for epoch comparisons. */
export const DECORATION_EARLY_BIRD_MS = DECORATION_EARLY_BIRD_DAYS * MS_PER_DAY;
/** Maximum equipped badges on a profile (frames allow at most one). */
export const MAX_EQUIPPED_BADGES = 3;
