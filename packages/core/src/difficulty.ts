import { z } from "zod";
import {
  DIFFICULTY_AGE_THRESHOLD_DAYS,
  DIFFICULTY_AGE_WEIGHT,
  DIFFICULTY_COMMENTS_THRESHOLD,
  DIFFICULTY_COMMENTS_WEIGHT,
  DIFFICULTY_HEURISTIC_EASY_MAX_SCORE,
  DIFFICULTY_HEURISTIC_MEDIUM_MAX_SCORE,
  DIFFICULTY_LABEL_SIGNALS,
  DIFFICULTY_LANGUAGE_ADJUSTMENT_DEFAULT,
  DIFFICULTY_LANGUAGE_WEIGHTS,
  DIFFICULTY_MANY_FILES_THRESHOLD,
  DIFFICULTY_MANY_FILES_WEIGHT,
  DIFFICULTY_VAGUE_BODY_MAX_LENGTH,
  DIFFICULTY_VAGUE_BODY_WEIGHT,
} from "./constants";
import {
  type DifficultySource,
  type DifficultyTier,
  difficultyTierSchema,
  nonNegativeIntegerSchema,
  nonNegativeNumberSchema,
} from "./types";

export const classifyIssueInputSchema = z.object({
  labels: z.array(z.string()),
  commentsCount: nonNegativeIntegerSchema,
  ageDays: nonNegativeNumberSchema,
  bodyLength: nonNegativeIntegerSchema,
  repoLanguage: z.string().nullish(),
  mentionedFilesCount: nonNegativeIntegerSchema.nullish(),
  manualOverride: difficultyTierSchema.nullish(),
});

export type ClassifyIssueInput = z.infer<typeof classifyIssueInputSchema>;

export interface ClassifyIssueResult {
  tier: DifficultyTier;
  score: number;
  source: DifficultySource;
  reasons: string[];
}

const easyLabelSignals = new Set<string>(DIFFICULTY_LABEL_SIGNALS.easy);
const hardLabelSignals = new Set<string>(DIFFICULTY_LABEL_SIGNALS.hard);

function normalizeLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, " ");
}

function tierForHeuristicScore(score: number): DifficultyTier {
  if (score <= DIFFICULTY_HEURISTIC_EASY_MAX_SCORE) {
    return "easy";
  }
  if (score <= DIFFICULTY_HEURISTIC_MEDIUM_MAX_SCORE) {
    return "medium";
  }
  return "hard";
}

/**
 * Classify an issue into an easy, medium or hard tier.
 *
 * Precedence: manual override, then strong labels (hard wins over easy when both
 * are present), then the weak heuristic score. The returned `score` is always the
 * heuristic score and `reasons` explains every signal that fired.
 *
 * @example
 * classifyIssue({
 *   labels: ["good first issue"],
 *   commentsCount: 2,
 *   ageDays: 10,
 *   bodyLength: 250,
 *   repoLanguage: "TypeScript",
 *   mentionedFilesCount: 1,
 * }).tier === "easy";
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

  const heuristicTier = tierForHeuristicScore(score);
  const normalizedLabels = new Set(
    parsed.labels.map(normalizeLabel).filter((label) => label.length > 0),
  );
  const matchedHard = [...normalizedLabels].filter((label) => hardLabelSignals.has(label)).sort();
  const matchedEasy = [...normalizedLabels].filter((label) => easyLabelSignals.has(label)).sort();

  let tier: DifficultyTier;
  let source: DifficultySource;
  const reasons: string[] = [];

  if (parsed.manualOverride !== null && parsed.manualOverride !== undefined) {
    tier = parsed.manualOverride;
    source = "manual";
    reasons.push(
      `Manual override sets difficulty to ${tier} (heuristic score ${score} would map to ${heuristicTier}).`,
    );
  } else if (matchedHard.length > 0) {
    tier = "hard";
    source = "label";
    reasons.push(`Hard label signal(s) matched: ${matchedHard.join(", ")}.`);
    if (matchedEasy.length > 0) {
      reasons.push(
        `Easy label signal(s) also present (${matchedEasy.join(", ")}) but hard takes precedence.`,
      );
    }
    reasons.push(`Heuristic score ${score} would map to ${heuristicTier}; label signal sets hard.`);
  } else if (matchedEasy.length > 0) {
    tier = "easy";
    source = "label";
    reasons.push(`Easy label signal(s) matched: ${matchedEasy.join(", ")}.`);
    reasons.push(`Heuristic score ${score} would map to ${heuristicTier}; label signal sets easy.`);
  } else {
    tier = heuristicTier;
    source = "heuristic";
    reasons.push(`No manual override or strong label; heuristic score ${score} maps to ${tier}.`);
  }

  reasons.push(...signalReasons);

  return {
    tier,
    score,
    source,
    reasons,
  };
}
