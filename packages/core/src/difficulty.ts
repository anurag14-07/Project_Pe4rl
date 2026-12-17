import { z } from "zod";
import {
  AI_RATING_MAX_DELTA,
  DIFFICULTY_AGE_THRESHOLD_DAYS,
  DIFFICULTY_AGE_WEIGHT,
  DIFFICULTY_COMMENTS_THRESHOLD,
  DIFFICULTY_COMMENTS_WEIGHT,
  DIFFICULTY_LABEL_SIGNALS,
  DIFFICULTY_LANGUAGE_ADJUSTMENT_DEFAULT,
  DIFFICULTY_LANGUAGE_WEIGHTS,
  DIFFICULTY_MANY_FILES_THRESHOLD,
  DIFFICULTY_MANY_FILES_WEIGHT,
  DIFFICULTY_VAGUE_BODY_MAX_LENGTH,
  DIFFICULTY_VAGUE_BODY_WEIGHT,
  EASY_LABEL_RATING,
  HARD_LABEL_RATING,
  RATING_BANDS,
  RATING_BY_HEURISTIC_SCORE,
  RATING_MAX,
  RATING_MIN,
} from "./constants";
import {
  type DifficultySource,
  type DifficultyTier,
  nonNegativeIntegerSchema,
  nonNegativeNumberSchema,
  type RatingSource,
  ratingSchema,
} from "./types";

export const classifyIssueInputSchema = z.object({
  labels: z.array(z.string()),
  commentsCount: nonNegativeIntegerSchema,
  ageDays: nonNegativeNumberSchema,
  bodyLength: nonNegativeIntegerSchema,
  repoLanguage: z.string().nullish(),
  mentionedFilesCount: nonNegativeIntegerSchema.nullish(),
  manualOverride: ratingSchema.nullish(),
});

export type ClassifyIssueInput = z.infer<typeof classifyIssueInputSchema>;

export interface ClassifyIssueResult {
  rating: number;
  tier: DifficultyTier;
  score: number;
  source: DifficultySource;
  reasons: string[];
}

export const finalRatingInputSchema = z.object({
  heuristic: ratingSchema,
  ai: ratingSchema.nullish(),
  manual: ratingSchema.nullish(),
});

export type FinalRatingInput = z.infer<typeof finalRatingInputSchema>;

export interface FinalRatingResult {
  rating: number;
  source: RatingSource;
  reasons: string[];
}

const easyLabelSignals = new Set<string>(DIFFICULTY_LABEL_SIGNALS.easy);
const hardLabelSignals = new Set<string>(DIFFICULTY_LABEL_SIGNALS.hard);

function normalizeLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Derive the display tier from a validated rating band. */
export function tierForRating(rating: number): DifficultyTier {
  const parsed = ratingSchema.parse(rating);
  if (parsed <= RATING_BANDS.easy.max) {
    return "easy";
  }
  if (parsed <= RATING_BANDS.medium.max) {
    return "medium";
  }
  return "hard";
}

function ratingForHeuristicScore(score: number): number {
  const lastIndex = RATING_BY_HEURISTIC_SCORE.length - 1;
  const index = Math.min(lastIndex, Math.max(0, Math.floor(score)));
  const rating = RATING_BY_HEURISTIC_SCORE[index];
  if (rating === undefined) {
    throw new Error("RATING_BY_HEURISTIC_SCORE must contain at least one anchor");
  }
  return rating;
}

/**
 * Classify an issue into a numeric rating and its derived difficulty band.
 *
 * Precedence: manual rating, then strong labels (hard wins over easy when both
 * are present), then the weak heuristic score. The returned `score` is always
 * the heuristic score and `reasons` explains every signal that fired.
 *
 * @example
 * classifyIssue({
 *   labels: ["good first issue"],
 *   commentsCount: 2,
 *   ageDays: 10,
 *   bodyLength: 250,
 *   repoLanguage: "TypeScript",
 *   mentionedFilesCount: 1,
 * }).rating === 600;
 */
export function classifyIssue(input: ClassifyIssueInput): ClassifyIssueResult {
  const parsed = classifyIssueInputSchema.parse(input);

  let score = 0;
  const signalReasons: string[] = [];

  if (parsed.commentsCount >= DIFFICULTY_COMMENTS_THRESHOLD) {
    score += DIFFICULTY_COMMENTS_WEIGHT;
    signalReasons.push(
      `Comments ${parsed.commentsCount} >= ${DIFFICULTY_COMMENTS_THRESHOLD}: +${DIFFICULTY_COMMENTS_WEIGHT}.`,
    );
  }
  if (parsed.ageDays >= DIFFICULTY_AGE_THRESHOLD_DAYS) {
    score += DIFFICULTY_AGE_WEIGHT;
    signalReasons.push(
      `Age ${parsed.ageDays} days >= ${DIFFICULTY_AGE_THRESHOLD_DAYS} days: +${DIFFICULTY_AGE_WEIGHT}.`,
    );
  }
  if (parsed.bodyLength < DIFFICULTY_VAGUE_BODY_MAX_LENGTH) {
    score += DIFFICULTY_VAGUE_BODY_WEIGHT;
    signalReasons.push(
      `Body length ${parsed.bodyLength} < ${DIFFICULTY_VAGUE_BODY_MAX_LENGTH}: +${DIFFICULTY_VAGUE_BODY_WEIGHT}.`,
    );
  }
  if (
    parsed.mentionedFilesCount !== null &&
    parsed.mentionedFilesCount !== undefined &&
    parsed.mentionedFilesCount >= DIFFICULTY_MANY_FILES_THRESHOLD
  ) {
    score += DIFFICULTY_MANY_FILES_WEIGHT;
    signalReasons.push(
      `Mentioned files ${parsed.mentionedFilesCount} >= ${DIFFICULTY_MANY_FILES_THRESHOLD}: +${DIFFICULTY_MANY_FILES_WEIGHT}.`,
    );
  }

  if (parsed.repoLanguage !== null && parsed.repoLanguage !== undefined) {
    const adjustment =
      DIFFICULTY_LANGUAGE_WEIGHTS[parsed.repoLanguage] ?? DIFFICULTY_LANGUAGE_ADJUSTMENT_DEFAULT;
    score += adjustment;
    signalReasons.push(`Language ${parsed.repoLanguage} adjustment: ${adjustment} point(s).`);
  }

  const heuristicRating = ratingForHeuristicScore(score);
  const heuristicTier = tierForRating(heuristicRating);
  const normalizedLabels = new Set(
    parsed.labels.map(normalizeLabel).filter((label) => label.length > 0),
  );
  const matchedHard = [...normalizedLabels].filter((label) => hardLabelSignals.has(label)).sort();
  const matchedEasy = [...normalizedLabels].filter((label) => easyLabelSignals.has(label)).sort();

  let rating: number;
  let source: DifficultySource;
  const reasons: string[] = [];

  if (parsed.manualOverride !== null && parsed.manualOverride !== undefined) {
    rating = parsed.manualOverride;
    source = "manual";
    reasons.push(
      `Manual override sets rating to ${rating} (${tierForRating(rating)} band; heuristic score ${score} would map to ${heuristicRating} in the ${heuristicTier} band).`,
    );
  } else if (matchedHard.length > 0) {
    rating = HARD_LABEL_RATING;
    source = "label";
    reasons.push(
      `Hard label signal(s) matched: ${matchedHard.join(", ")}. Rating set to ${rating}.`,
    );
    if (matchedEasy.length > 0) {
      reasons.push(
        `Easy label signal(s) also present (${matchedEasy.join(", ")}) but hard takes precedence.`,
      );
    }
    reasons.push(
      `Heuristic score ${score} would map to ${heuristicRating} (${heuristicTier}); label signal sets ${rating}.`,
    );
  } else if (matchedEasy.length > 0) {
    rating = EASY_LABEL_RATING;
    source = "label";
    reasons.push(
      `Easy label signal(s) matched: ${matchedEasy.join(", ")}. Rating set to ${rating}.`,
    );
    reasons.push(
      `Heuristic score ${score} would map to ${heuristicRating} (${heuristicTier}); label signal sets ${rating}.`,
    );
  } else {
    rating = heuristicRating;
    source = "heuristic";
    reasons.push(
      `No manual override or strong label; heuristic score ${score} maps to rating ${rating} (${heuristicTier}).`,
    );
  }

  reasons.push(...signalReasons);

  return {
    rating,
    tier: tierForRating(rating),
    score,
    source,
    reasons,
  };
}

/**
 * Choose the final rating when a future AI value is available. Manual ratings
 * win outright. AI values are clamped to +/-400 around the heuristic baseline;
 * a clamped AI result keeps source "ai" (the "calibrated" source is reserved
 * for a future outcome-based step).
 *
 * @example
 * finalRating({ heuristic: 600, ai: 1200 }).rating === 1000;
 */
export function finalRating(input: FinalRatingInput): FinalRatingResult {
  const parsed = finalRatingInputSchema.parse(input);

  if (parsed.manual !== null && parsed.manual !== undefined) {
    const reasons = [
      `Manual rating ${parsed.manual} wins over heuristic ${parsed.heuristic}${parsed.ai === null || parsed.ai === undefined ? "" : ` and AI ${parsed.ai}`}.`,
    ];
    return { rating: parsed.manual, source: "manual", reasons };
  }

  if (parsed.ai === null || parsed.ai === undefined) {
    return {
      rating: parsed.heuristic,
      source: "heuristic",
      reasons: [`No manual or AI rating; heuristic baseline ${parsed.heuristic} used.`],
    };
  }

  const lower = Math.max(RATING_MIN, parsed.heuristic - AI_RATING_MAX_DELTA);
  const upper = Math.min(RATING_MAX, parsed.heuristic + AI_RATING_MAX_DELTA);
  const rating = Math.min(upper, Math.max(lower, parsed.ai));
  const reasons = [
    rating === parsed.ai
      ? `AI rating ${parsed.ai} accepted within ${lower}..${upper} around heuristic ${parsed.heuristic}.`
      : `AI rating ${parsed.ai} clamped to ${rating} (allowed ${lower}..${upper} around heuristic ${parsed.heuristic}).`,
  ];
  return { rating, source: "ai", reasons };
}
