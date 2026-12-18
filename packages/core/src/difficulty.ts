import { z } from "zod";
import {
  AI_RATING_REASON_MAX_LENGTH,
  DIFFICULTY_AGE_THRESHOLD_DAYS,
  DIFFICULTY_AGE_WEIGHT,
  DIFFICULTY_CODE_BLOCK_MIN_COUNT,
  DIFFICULTY_CODE_FENCE_MIN_LENGTH,
  DIFFICULTY_COMMENTS_THRESHOLD,
  DIFFICULTY_COMMENTS_WEIGHT,
  DIFFICULTY_DOCS_LABELS,
  DIFFICULTY_FEATURE_LABEL_WEIGHT,
  DIFFICULTY_FEATURE_LABELS,
  DIFFICULTY_LABEL_SIGNALS,
  DIFFICULTY_LANGUAGE_ADJUSTMENT_DEFAULT,
  DIFFICULTY_LANGUAGE_WEIGHTS,
  DIFFICULTY_LONG_BODY_MIN_LENGTH,
  DIFFICULTY_LONG_BODY_WEIGHT,
  DIFFICULTY_MANY_FILES_THRESHOLD,
  DIFFICULTY_MANY_FILES_WEIGHT,
  DIFFICULTY_STACK_TRACE_MIN_FRAMES,
  DIFFICULTY_TRACE_OR_CODE_WEIGHT,
  DIFFICULTY_TRIVIAL_TITLE_KEYWORDS,
  DIFFICULTY_TRIVIAL_WEIGHT,
  DIFFICULTY_VAGUE_BODY_MAX_LENGTH,
  DIFFICULTY_VAGUE_BODY_WEIGHT,
  EASY_LABEL_RATING,
  HARD_LABEL_RATING,
  HEURISTIC_SCORE_MAX,
  HEURISTIC_SCORE_MIN,
  RATING_BY_HEURISTIC_SCORE,
  RATING_MAX,
  RATING_MIN,
  RATING_STEP,
} from "./constants";
import {
  type ClassifySource,
  nonNegativeIntegerSchema,
  nonNegativeNumberSchema,
  type RatingSource,
  ratingSchema,
} from "./types";

export const classifyIssueInputSchema = z.object({
  title: z.string().nullish(),
  body: z.string().nullish(),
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
  score: number;
  source: ClassifySource;
  reasons: string[];
}

export const finalRatingInputSchema = z.object({
  heuristic: ratingSchema,
  ai: ratingSchema.nullish(),
  manual: ratingSchema.nullish(),
  fallbackSource: z.enum(["label", "heuristic"]).optional(),
});

export type FinalRatingInput = z.infer<typeof finalRatingInputSchema>;

export interface FinalRatingResult {
  rating: number;
  source: RatingSource;
  reasons: string[];
}

/** Zod schema for the AI rater's JSON object. Range/step are enforced by normalizeAiRating. */
export const aiRatingOutputSchema = z
  .object({
    rating: z.number().finite(),
    reason: z.string().trim().min(1).max(AI_RATING_REASON_MAX_LENGTH),
    confidence: z.number().min(0).max(1),
  })
  .strict();

export type AiRatingOutput = z.infer<typeof aiRatingOutputSchema>;

/** Round to the step grid and clamp to the supported rating range. */
export function normalizeAiRating(value: number): number {
  const parsed = z.number().finite().parse(value);
  const rounded = Math.round(parsed / RATING_STEP) * RATING_STEP;
  return Math.min(RATING_MAX, Math.max(RATING_MIN, rounded));
}

/** Strip at most one surrounding Markdown code fence; anything else is left for JSON.parse. */
export function stripSingleJsonFence(text: string): string {
  const trimmed = text.trim();
  const match = /^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
  return match?.[1] ?? trimmed;
}

/** Strictly parse the model output: optional single fence, JSON only, then zod. */
export function parseAiRatingOutput(text: string): AiRatingOutput {
  const parsed: unknown = JSON.parse(stripSingleJsonFence(text));
  return aiRatingOutputSchema.parse(parsed);
}

const easyLabelSignals = new Set<string>(DIFFICULTY_LABEL_SIGNALS.easy);
const hardLabelSignals = new Set<string>(DIFFICULTY_LABEL_SIGNALS.hard);
const docsLabelSignals = new Set<string>(DIFFICULTY_DOCS_LABELS);
const featureLabelSignals = new Set<string>(DIFFICULTY_FEATURE_LABELS);

const PYTHON_TRACEBACK_HEADER = /^\s*Traceback \(most recent call last\):\s*$/m;
const PYTHON_FRAME = /^\s*File ".+", line \d+(?:, in .+)?\s*$/;
const JS_FRAME =
  /^\s*at\s+(?:async\s+)?(?:new\s+)?(?:.+?\s+\()?(?:file:\/\/)?[^\s()]+:\d+:\d+\)?\s*$/;
const JAVA_FRAME = /^\s*at\s+[\w$.<>/-]+\([^():\s]+:\d+\)\s*$/;
const CSHARP_FRAME = /^\s*at\s+.+\(.*\)\s+in\s+.+:line\s+\d+\s*$/;
const RUST_PANIC_HEADER = /^\s*thread\s+'.+'\s+panicked at\s+.+:\d+:\d+.*$/m;
const RUST_BACKTRACE_HEADER = /^\s*stack backtrace:\s*$/m;
const RUST_FRAME = /^\s*\d+:\s+\S/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildTrivialTitlePattern(): RegExp {
  const forms = new Set<string>();
  for (const keyword of DIFFICULTY_TRIVIAL_TITLE_KEYWORDS) {
    const normalized = keyword.toLowerCase();
    forms.add(normalized);
    if (!normalized.endsWith("s")) {
      forms.add(`${normalized}s`);
    }
    forms.add(normalized.endsWith("e") ? `${normalized}d` : `${normalized}ed`);
  }
  const alternatives = [...forms]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  return alternatives.length === 0 ? /(?!)/ : new RegExp(`\\b(?:${alternatives})\\b`, "i");
}

const TRIVIAL_TITLE_PATTERN = buildTrivialTitlePattern();

function normalizeLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, " ");
}

function countCompleteFencedCodeBlocks(body: string): number {
  let open: { readonly char: string; readonly length: number } | null = null;
  let complete = 0;
  for (const line of body.split(/\r?\n/)) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (match === null) continue;
    const fence = match[1];
    const rest = match[2];
    if (fence === undefined || rest === undefined) continue;
    if (fence.length < DIFFICULTY_CODE_FENCE_MIN_LENGTH) continue;
    const char = fence[0];
    if (char === undefined) continue;
    if (open === null) {
      if (char === "`" && rest.includes("`")) continue;
      open = { char, length: fence.length };
      continue;
    }
    if (char === open.char && fence.length >= open.length && rest.trim().length === 0) {
      complete += 1;
      open = null;
    }
  }
  return complete;
}

function hasStackTrace(body: string): boolean {
  if (PYTHON_TRACEBACK_HEADER.test(body) || RUST_PANIC_HEADER.test(body)) {
    return true;
  }
  const hasRustBacktrace = RUST_BACKTRACE_HEADER.test(body);
  let frames = 0;
  for (const line of body.split(/\r?\n/)) {
    const isFrame =
      PYTHON_FRAME.test(line) ||
      JS_FRAME.test(line) ||
      JAVA_FRAME.test(line) ||
      CSHARP_FRAME.test(line) ||
      (hasRustBacktrace && RUST_FRAME.test(line));
    if (!isFrame) continue;
    frames += 1;
    if (frames >= DIFFICULTY_STACK_TRACE_MIN_FRAMES) {
      return true;
    }
  }
  return false;
}

function ratingForHeuristicScore(score: number): number {
  const floored = Math.floor(score);
  const clamped = Math.min(HEURISTIC_SCORE_MAX, Math.max(HEURISTIC_SCORE_MIN, floored));
  const index = clamped - HEURISTIC_SCORE_MIN;
  const rating = RATING_BY_HEURISTIC_SCORE[index];
  if (rating === undefined) {
    throw new Error("RATING_BY_HEURISTIC_SCORE is missing an anchor for the heuristic score range");
  }
  return rating;
}

/**
 * Classify an issue into a numeric rating and heuristic score.
 *
 * Precedence: manual rating, then strong labels (hard wins over easy when both
 * are present), then the weak heuristic score. The returned `score` is always
 * the heuristic score and `reasons` explains every signal that fired.
 *
 * @example
 * classifyIssue({
 *   title: "Support custom themes",
 *   body: null,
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
  const normalizedLabels = new Set(
    parsed.labels.map(normalizeLabel).filter((label) => label.length > 0),
  );
  const titleMatch = TRIVIAL_TITLE_PATTERN.exec(parsed.title ?? "");
  const matchedDocs = [...normalizedLabels].filter((label) => docsLabelSignals.has(label)).sort();
  const isTrivial = titleMatch !== null || matchedDocs.length > 0;

  let score = 0;
  const signalReasons: string[] = [];

  if (isTrivial) {
    const trivialParts: string[] = [];
    if (titleMatch !== null) {
      trivialParts.push(`title keyword "${titleMatch[0]}"`);
    }
    if (matchedDocs.length > 0) {
      trivialParts.push(`docs label(s) ${matchedDocs.join(", ")}`);
    }
    score += DIFFICULTY_TRIVIAL_WEIGHT;
    signalReasons.push(
      `Trivial signal (${trivialParts.join("; ")}): ${DIFFICULTY_TRIVIAL_WEIGHT}.`,
    );
  }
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
  if (!isTrivial && parsed.bodyLength < DIFFICULTY_VAGUE_BODY_MAX_LENGTH) {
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
  if (parsed.bodyLength >= DIFFICULTY_LONG_BODY_MIN_LENGTH) {
    score += DIFFICULTY_LONG_BODY_WEIGHT;
    signalReasons.push(
      `Body length ${parsed.bodyLength} >= ${DIFFICULTY_LONG_BODY_MIN_LENGTH}: +${DIFFICULTY_LONG_BODY_WEIGHT}.`,
    );
  }

  const bodyText = parsed.body ?? "";
  const stackTrace = hasStackTrace(bodyText);
  const codeBlockCount = countCompleteFencedCodeBlocks(bodyText);
  const textSignalParts: string[] = [];
  if (stackTrace) {
    textSignalParts.push("stack trace detected");
  }
  if (codeBlockCount >= DIFFICULTY_CODE_BLOCK_MIN_COUNT) {
    textSignalParts.push(`${codeBlockCount} complete fenced code blocks detected`);
  }
  if (textSignalParts.length > 0) {
    score += DIFFICULTY_TRACE_OR_CODE_WEIGHT;
    signalReasons.push(
      `Text signal (${textSignalParts.join("; ")}): +${DIFFICULTY_TRACE_OR_CODE_WEIGHT}.`,
    );
  }

  const matchedFeature = [...normalizedLabels]
    .filter((label) => featureLabelSignals.has(label))
    .sort();
  if (matchedFeature.length > 0) {
    score += DIFFICULTY_FEATURE_LABEL_WEIGHT;
    signalReasons.push(
      `Feature label signal(s) matched: ${matchedFeature.join(", ")}: +${DIFFICULTY_FEATURE_LABEL_WEIGHT}.`,
    );
  }

  if (parsed.repoLanguage !== null && parsed.repoLanguage !== undefined) {
    const adjustment =
      DIFFICULTY_LANGUAGE_WEIGHTS[parsed.repoLanguage] ?? DIFFICULTY_LANGUAGE_ADJUSTMENT_DEFAULT;
    score += adjustment;
    signalReasons.push(`Language ${parsed.repoLanguage} adjustment: ${adjustment} point(s).`);
  }

  if (score > HEURISTIC_SCORE_MAX) {
    signalReasons.push(`Heuristic score ${score} capped at ${HEURISTIC_SCORE_MAX}.`);
  }
  if (score < HEURISTIC_SCORE_MIN) {
    signalReasons.push(`Heuristic score ${score} floored at ${HEURISTIC_SCORE_MIN}.`);
  }
  score = Math.min(HEURISTIC_SCORE_MAX, Math.max(HEURISTIC_SCORE_MIN, score));

  const heuristicRating = ratingForHeuristicScore(score);
  const matchedHard = [...normalizedLabels].filter((label) => hardLabelSignals.has(label)).sort();
  const matchedEasy = [...normalizedLabels].filter((label) => easyLabelSignals.has(label)).sort();

  let rating: number;
  let source: ClassifySource;
  const reasons: string[] = [];

  if (parsed.manualOverride !== null && parsed.manualOverride !== undefined) {
    rating = parsed.manualOverride;
    source = "manual";
    reasons.push(
      `Manual override sets rating to ${rating} (heuristic score ${score} would map to ${heuristicRating}).`,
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
      `Heuristic score ${score} would map to ${heuristicRating}; label signal sets ${rating}.`,
    );
  } else if (matchedEasy.length > 0) {
    rating = EASY_LABEL_RATING;
    source = "label";
    reasons.push(
      `Easy label signal(s) matched: ${matchedEasy.join(", ")}. Rating set to ${rating}.`,
    );
    reasons.push(
      `Heuristic score ${score} would map to ${heuristicRating}; label signal sets ${rating}.`,
    );
  } else {
    rating = heuristicRating;
    source = "heuristic";
    reasons.push(
      `No manual override or strong label; heuristic score ${score} maps to rating ${rating}.`,
    );
  }

  reasons.push(...signalReasons);

  return {
    rating,
    score,
    source,
    reasons,
  };
}

/**
 * Choose the final rating with precedence manual > AI > label > heuristic.
 * Manual ratings always win and AI values are already normalized to the
 * supported grid and range. The "calibrated" source stays reserved for a
 * future outcome-based step and is never emitted here.
 *
 * @example
 * finalRating({ heuristic: 600, ai: 1200 }).rating === 1200;
 */
export function finalRating(input: FinalRatingInput): FinalRatingResult {
  const parsed = finalRatingInputSchema.parse(input);

  if (parsed.manual !== null && parsed.manual !== undefined) {
    const reasons = [
      `Manual rating ${parsed.manual} wins over heuristic ${parsed.heuristic}${parsed.ai === null || parsed.ai === undefined ? "" : ` and AI ${parsed.ai}`}.`,
    ];
    return { rating: parsed.manual, source: "manual", reasons };
  }

  if (parsed.ai !== null && parsed.ai !== undefined) {
    return {
      rating: parsed.ai,
      source: "ai",
      reasons: [`AI rating ${parsed.ai} wins over heuristic ${parsed.heuristic}.`],
    };
  }

  const fallbackSource = parsed.fallbackSource ?? "heuristic";
  return {
    rating: parsed.heuristic,
    source: fallbackSource,
    reasons: [`No manual or AI rating; ${fallbackSource} rating ${parsed.heuristic} used.`],
  };
}
