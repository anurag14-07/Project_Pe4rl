import { z } from "zod";
import {
  DECORATION_EARLY_BIRD_MS,
  DECORATION_FIVE_MERGES,
  DECORATION_HARD_HITTER_MERGES,
  DECORATION_HARD_RATING_MIN,
  DECORATION_HELPED_SMALL_REPO_MAX_STARS,
  DECORATION_POLYGLOT_LANGUAGES,
  DECORATION_TEN_MERGES,
  DECORATION_WEEKLY_STREAK_4,
  DECORATION_WEEKLY_STREAK_12,
  MILESTONES,
} from "./constants";
import { computeStreak } from "./streak";
import { epochMillisecondsSchema, integerSchema, nonEmptyTextSchema } from "./types";

/**
 * Decoration catalog and deterministic unlock rules (Part 09).
 *
 * The worker evaluates these pure rules after merged awards and nightly, then
 * inserts new `user_decorations` rows with ON CONFLICT DO NOTHING. Decorations
 * are permanent: reversing points lowers totals but never removes an earned
 * decoration. Visuals are asset references only; no user-uploaded assets exist.
 */

export const DECORATION_RARITIES = ["common", "rare", "epic", "legendary"] as const;
export const decorationRaritySchema = z.enum(DECORATION_RARITIES);
export type DecorationRarity = (typeof DECORATION_RARITIES)[number];

export const DECORATION_KINDS = ["frame", "badge", "name_effect"] as const;
export const decorationKindSchema = z.enum(DECORATION_KINDS);
export type DecorationKind = (typeof DECORATION_KINDS)[number];

export interface DecorationDefinition {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly rarity: DecorationRarity;
  readonly kind: DecorationKind;
  readonly assetRef: string;
}

/** Ordered catalog; keys are stable identifiers stored in `decorations.key`. */
export const DECORATION_CATALOG = [
  {
    key: "first_merge",
    name: "First Merge",
    description: "Merged your first pull request.",
    rarity: "common",
    kind: "badge",
    assetRef: "decorations/first-merge.svg",
  },
  {
    key: "five_merges",
    name: "Five Merges",
    description: "Merged five pull requests.",
    rarity: "common",
    kind: "badge",
    assetRef: "decorations/five-merges.svg",
  },
  {
    key: "ten_merges",
    name: "Ten Merges",
    description: "Merged ten pull requests.",
    rarity: "rare",
    kind: "badge",
    assetRef: "decorations/ten-merges.svg",
  },
  {
    key: "weekly_streak_4",
    name: "Four-Week Streak",
    description: "Contributed in four consecutive UTC weeks.",
    rarity: "rare",
    kind: "badge",
    assetRef: "decorations/weekly-streak-4.svg",
  },
  {
    key: "weekly_streak_12",
    name: "Twelve-Week Streak",
    description: "Contributed in twelve consecutive UTC weeks.",
    rarity: "epic",
    kind: "badge",
    assetRef: "decorations/weekly-streak-12.svg",
  },
  {
    key: "polyglot_5",
    name: "Polyglot",
    description: "Merged work in five different repository languages.",
    rarity: "epic",
    kind: "badge",
    assetRef: "decorations/polyglot-5.svg",
  },
  {
    key: "helped_small_repo",
    name: "Small Repo Champion",
    description: "Merged a pull request in a repository under 100 stars.",
    rarity: "rare",
    kind: "badge",
    assetRef: "decorations/helped-small-repo.svg",
  },
  {
    key: "hard_hitter",
    name: "Hard Hitter",
    description: "Merged three hard issues.",
    rarity: "epic",
    kind: "badge",
    assetRef: "decorations/hard-hitter.svg",
  },
  {
    key: "early_bird",
    name: "Early Bird",
    description: "Was the first to merge in a repository during its first 100 listed days.",
    rarity: "rare",
    kind: "badge",
    assetRef: "decorations/early-bird.svg",
  },
  {
    key: "frame_kindled",
    name: "Kindled Frame",
    description: "Profile frame unlocked at Kindled (200 points).",
    rarity: "rare",
    kind: "frame",
    assetRef: "decorations/frame-kindled.svg",
  },
  {
    key: "frame_blazing",
    name: "Blazing Frame",
    description: "Profile frame unlocked at Blazing (500 points).",
    rarity: "rare",
    kind: "frame",
    assetRef: "decorations/frame-blazing.svg",
  },
  {
    key: "frame_luminary",
    name: "Luminary Frame",
    description: "Profile frame unlocked at Luminary (4,000 points).",
    rarity: "epic",
    kind: "frame",
    assetRef: "decorations/frame-luminary.svg",
  },
  {
    key: "frame_legend",
    name: "Legend Frame",
    description: "Profile frame unlocked at Legend (20,000 points).",
    rarity: "legendary",
    kind: "frame",
    assetRef: "decorations/frame-legend.svg",
  },
  {
    key: "name_effect_starforged",
    name: "Starforged Name",
    description: "Profile name effect unlocked at Starforged (7,500 points).",
    rarity: "epic",
    kind: "name_effect",
    assetRef: "decorations/name-effect-starforged.svg",
  },
  {
    key: "name_effect_legend",
    name: "Legend Name",
    description: "Profile name effect unlocked at Legend (20,000 points).",
    rarity: "legendary",
    kind: "name_effect",
    assetRef: "decorations/name-effect-legend.svg",
  },
] as const satisfies readonly DecorationDefinition[];

export const DECORATION_KEYS = DECORATION_CATALOG.map((decoration) => decoration.key);
export type DecorationKey = (typeof DECORATION_CATALOG)[number]["key"];

/** Tier-based decorations: a milestone name maps to threshold in MILESTONES. */
const TIER_DECORATION_RULES = [
  { key: "frame_kindled", milestoneName: "Kindled" },
  { key: "frame_blazing", milestoneName: "Blazing" },
  { key: "frame_luminary", milestoneName: "Luminary" },
  { key: "frame_legend", milestoneName: "Legend" },
  { key: "name_effect_starforged", milestoneName: "Starforged" },
  { key: "name_effect_legend", milestoneName: "Legend" },
] as const;

function milestoneThreshold(name: string): number {
  const milestone = MILESTONES.find((entry) => entry.name === name);
  if (milestone === undefined) {
    throw new Error(`Unknown milestone ${name}`);
  }
  return milestone.points;
}

/** Catalog definition for a decoration key, or null when unknown. */
export function decorationByKey(key: string): DecorationDefinition | null {
  return DECORATION_CATALOG.find((decoration) => decoration.key === key) ?? null;
}

export const decorationMergeSchema = z
  .object({
    /** Points awarded by the merged PR ledger row (positive). */
    points: integerSchema,
    /** Ledger row creation time in epoch milliseconds. */
    createdAtMs: epochMillisecondsSchema,
    /** Lowercased repository full name used to group merges per repo. */
    repoKey: nonEmptyTextSchema,
    language: z.string().nullable(),
    repoStars: z.number().int().min(0).nullable(),
    repoListedAtMs: epochMillisecondsSchema.nullable(),
    /** Frozen numeric rating at claim time, when the merge came from a claim. */
    ratingAtClaim: z.number().int().nullable(),
  })
  .strict();

export type DecorationMerge = z.infer<typeof decorationMergeSchema>;

export const evaluateDecorationsInputSchema = z
  .object({
    totalPoints: integerSchema,
    merges: z.array(decorationMergeSchema),
    nowMs: epochMillisecondsSchema,
  })
  .strict();

export type EvaluateDecorationsInput = z.input<typeof evaluateDecorationsInputSchema>;

export interface DecorationEvaluation {
  /** Unlocked decoration keys in catalog order. */
  readonly awardedKeys: string[];
  /** Human-readable diagnostics explaining each unlock decision. */
  readonly reasons: string[];
}

/**
 * Evaluate every deterministic decoration rule against a user's merged ledger
 * awards. Rules are independent and idempotent: callers insert the returned
 * keys with ON CONFLICT DO NOTHING. Already-earned decorations are never
 * revoked here; a point reversal simply lowers `totalPoints` for future
 * evaluations.
 *
 * @example
 * evaluateDecorations({ totalPoints: 50, merges: [merge], nowMs }).awardedKeys
 *   includes "first_merge" and "frame_kindled" (when totalPoints >= 200).
 */
export function evaluateDecorations(input: EvaluateDecorationsInput): DecorationEvaluation {
  const parsed = evaluateDecorationsInputSchema.parse(input);
  const { merges, totalPoints, nowMs } = parsed;
  const unlocked = new Set<string>();
  const reasons: string[] = [];

  if (merges.length >= 1) {
    unlocked.add("first_merge");
    reasons.push(`first_merge: ${merges.length} merged PR award(s).`);
  }
  if (merges.length >= DECORATION_FIVE_MERGES) {
    unlocked.add("five_merges");
    reasons.push(`five_merges: ${merges.length} merged PR awards (>= ${DECORATION_FIVE_MERGES}).`);
  }
  if (merges.length >= DECORATION_TEN_MERGES) {
    unlocked.add("ten_merges");
    reasons.push(`ten_merges: ${merges.length} merged PR awards (>= ${DECORATION_TEN_MERGES}).`);
  }

  if (merges.length > 0) {
    const streak = computeStreak(
      merges.map((merge) => merge.createdAtMs),
      nowMs,
    );
    if (streak.best >= DECORATION_WEEKLY_STREAK_4) {
      unlocked.add("weekly_streak_4");
      reasons.push(`weekly_streak_4: best UTC-week streak ${streak.best} (>= 4).`);
    }
    if (streak.best >= DECORATION_WEEKLY_STREAK_12) {
      unlocked.add("weekly_streak_12");
      reasons.push(`weekly_streak_12: best UTC-week streak ${streak.best} (>= 12).`);
    }
  }

  const languages = new Set<string>();
  for (const merge of merges) {
    const normalized = merge.language?.trim().toLowerCase() ?? "";
    if (normalized.length > 0) {
      languages.add(normalized);
    }
  }
  if (languages.size >= DECORATION_POLYGLOT_LANGUAGES) {
    unlocked.add("polyglot_5");
    reasons.push(
      `polyglot_5: merged in ${languages.size} distinct language(s) (>= ${DECORATION_POLYGLOT_LANGUAGES}).`,
    );
  }

  const smallRepoMerges = merges.filter(
    (merge) => merge.repoStars !== null && merge.repoStars < DECORATION_HELPED_SMALL_REPO_MAX_STARS,
  );
  if (smallRepoMerges.length > 0) {
    unlocked.add("helped_small_repo");
    reasons.push(
      `helped_small_repo: ${smallRepoMerges.length} merge(s) in repositories with fewer than ${DECORATION_HELPED_SMALL_REPO_MAX_STARS} stars.`,
    );
  }

  const hardMerges = merges.filter(
    (merge) => merge.ratingAtClaim !== null && merge.ratingAtClaim >= DECORATION_HARD_RATING_MIN,
  );
  if (hardMerges.length >= DECORATION_HARD_HITTER_MERGES) {
    unlocked.add("hard_hitter");
    reasons.push(
      `hard_hitter: ${hardMerges.length} hard merge(s) (rating >= ${DECORATION_HARD_RATING_MIN}).`,
    );
  }

  const earliestByRepo = new Map<string, number>();
  for (const merge of merges) {
    const current = earliestByRepo.get(merge.repoKey);
    if (current === undefined || merge.createdAtMs < current) {
      earliestByRepo.set(merge.repoKey, merge.createdAtMs);
    }
  }
  let earlyBirdRepo: string | null = null;
  for (const [repoKey, earliestMs] of earliestByRepo) {
    const repoMerges = merges.filter((merge) => merge.repoKey === repoKey);
    const listedAtValues = repoMerges
      .map((merge) => merge.repoListedAtMs)
      .filter((value): value is number => value !== null);
    const listedAtMs = listedAtValues.length > 0 ? Math.min(...listedAtValues) : null;
    if (
      listedAtMs !== null &&
      earliestMs >= listedAtMs &&
      earliestMs <= listedAtMs + DECORATION_EARLY_BIRD_MS
    ) {
      earlyBirdRepo = repoKey;
      break;
    }
  }
  if (earlyBirdRepo !== null) {
    reasons.push(
      `early_bird: first merge in ${earlyBirdRepo} landed within the first 100 listed days.`,
    );
    unlocked.add("early_bird");
  }

  for (const rule of TIER_DECORATION_RULES) {
    const threshold = milestoneThreshold(rule.milestoneName);
    if (totalPoints >= threshold) {
      unlocked.add(rule.key);
      reasons.push(
        `${rule.key}: ${totalPoints} total points >= ${rule.milestoneName} threshold (${threshold}).`,
      );
    }
  }

  return {
    awardedKeys: DECORATION_CATALOG.filter((decoration) => unlocked.has(decoration.key)).map(
      (decoration) => decoration.key,
    ),
    reasons,
  };
}
