import { z } from "zod";
import {
  ADMIN_MESSAGE_MAX_LENGTH,
  ADMIN_MESSAGE_MIN_LENGTH,
  MANUAL_DIFFICULTY_RATINGS,
  MIN_SUBMISSION_OPEN_ISSUES,
  SUBMISSION_DECISION_MESSAGE_MAX_LENGTH,
  SUBMISSION_DECISION_MESSAGE_MIN_LENGTH,
  SUBMISSION_PITCH_MAX_LENGTH,
  SUBMISSION_PITCH_MIN_LENGTH,
  SUBMISSION_PROJECT_NAME_MAX_LENGTH,
  SUBMISSION_PROJECT_NAME_MIN_LENGTH,
  SUBMISSION_PUSH_WINDOW_DAYS,
  SUBMISSION_PUSH_WINDOW_MS,
  SUBMISSION_README_EXCERPT_MAX_LENGTH,
  SUBMISSION_WANTED_SUPPORT_MAX_LENGTH,
  SUBMISSION_WANTED_SUPPORT_MIN_LENGTH,
} from "./constants";
import { epochMillisecondsSchema, nonNegativeIntegerSchema, ratingSchema } from "./types";

/**
 * Pure submission rules: strict GitHub repository URL parsing/normalization,
 * pitch validation, fact snapshot validation and the auto-gate quality bar.
 * No network or database access happens here; the worker fetches facts once
 * and passes this normalized snapshot in.
 */

// ---------------------------------------------------------------------------
// Repository URL parsing
// ---------------------------------------------------------------------------

/** GitHub account logins: alphanumeric with inner hyphens, 1-39 chars. */
const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
/** GitHub repository names: letters, digits, dot, underscore, hyphen, 1-100 chars. */
const NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
/** Only canonical https://github.com/owner/name with an optional trailing slash. */
const REPO_URL_PATTERN = /^https:\/\/github\.com\/([^/?#]+)\/([^/?#]+)\/?$/;

export interface SubmissionRepoUrl {
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly normalizedUrl: string;
}

export type ParseSubmissionRepoUrlResult =
  | { readonly ok: true; readonly value: SubmissionRepoUrl }
  | { readonly ok: false; readonly error: string };

export const parseSubmissionRepoUrlInputSchema = z.object({ url: z.string() }).strict();
export type ParseSubmissionRepoUrlInput = z.input<typeof parseSubmissionRepoUrlInputSchema>;

/**
 * Strictly parse `https://github.com/{owner}/{name}` and normalize it to
 * lowercase with no trailing slash. Extra paths, queries, fragments, ports,
 * credentials, `www.`, other schemes and `.git` suffixes are rejected.
 *
 * @example
 * parseSubmissionRepoUrl({ url: "https://github.com/Owner/Repo/" }).value.normalizedUrl ===
 *   "https://github.com/owner/repo";
 */
export function parseSubmissionRepoUrl(
  input: ParseSubmissionRepoUrlInput,
): ParseSubmissionRepoUrlResult {
  const { url } = parseSubmissionRepoUrlInputSchema.parse(input);
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Enter a GitHub repository URL." };
  }
  if (trimmed.includes("?") || trimmed.includes("#")) {
    return {
      ok: false,
      error: "Use the plain repository URL without a query string or fragment.",
    };
  }
  const match = REPO_URL_PATTERN.exec(trimmed);
  if (match === null) {
    return {
      ok: false,
      error: "Use the format https://github.com/owner/repo.",
    };
  }
  const rawOwner = match[1];
  const rawName = match[2];
  if (rawOwner === undefined || rawName === undefined) {
    return { ok: false, error: "Use the format https://github.com/owner/repo." };
  }
  if (!OWNER_PATTERN.test(rawOwner)) {
    return {
      ok: false,
      error: "The repository owner must be a valid GitHub username or organization.",
    };
  }
  if (
    !NAME_PATTERN.test(rawName) ||
    rawName === "." ||
    rawName === ".." ||
    rawName.toLowerCase().endsWith(".git")
  ) {
    return { ok: false, error: "The repository name is not valid." };
  }
  const owner = rawOwner.toLowerCase();
  const name = rawName.toLowerCase();
  const fullName = `${owner}/${name}`;
  return {
    ok: true,
    value: {
      owner,
      name,
      fullName,
      normalizedUrl: `https://github.com/${fullName}`,
    },
  };
}

// ---------------------------------------------------------------------------
// Pitch and fact snapshot
// ---------------------------------------------------------------------------

/** Pitch text: trimmed, 50-1500 characters as required by the submission form. */
export const submissionPitchSchema = z
  .string({ error: "Write a pitch for the repository." })
  .trim()
  .min(
    SUBMISSION_PITCH_MIN_LENGTH,
    `Pitch must be at least ${SUBMISSION_PITCH_MIN_LENGTH} characters.`,
  )
  .max(
    SUBMISSION_PITCH_MAX_LENGTH,
    `Pitch must be at most ${SUBMISSION_PITCH_MAX_LENGTH} characters.`,
  );

/** Project display name shown on the My repo form and admin review. */
export const submissionProjectNameSchema = z
  .string({ error: "Enter a project name." })
  .trim()
  .min(
    SUBMISSION_PROJECT_NAME_MIN_LENGTH,
    `Project name must be at least ${SUBMISSION_PROJECT_NAME_MIN_LENGTH} characters.`,
  )
  .max(
    SUBMISSION_PROJECT_NAME_MAX_LENGTH,
    `Project name must be at most ${SUBMISSION_PROJECT_NAME_MAX_LENGTH} characters.`,
  );

/** "What do you want from MUGEN?" support request text. */
export const submissionWantedSupportSchema = z
  .string({ error: "Tell us what you want from MUGEN." })
  .trim()
  .min(
    SUBMISSION_WANTED_SUPPORT_MIN_LENGTH,
    `Tell us what you want from MUGEN in at least ${SUBMISSION_WANTED_SUPPORT_MIN_LENGTH} characters.`,
  )
  .max(
    SUBMISSION_WANTED_SUPPORT_MAX_LENGTH,
    `Keep the support request under ${SUBMISSION_WANTED_SUPPORT_MAX_LENGTH} characters.`,
  );

/** Optional admin decision message; required at the HTTP boundary for decisions. */
export const submissionDecisionMessageSchema = z
  .string({ error: "Write a message for the submitter." })
  .trim()
  .min(
    SUBMISSION_DECISION_MESSAGE_MIN_LENGTH,
    `Message must be at least ${SUBMISSION_DECISION_MESSAGE_MIN_LENGTH} characters.`,
  )
  .max(
    SUBMISSION_DECISION_MESSAGE_MAX_LENGTH,
    `Message must be at most ${SUBMISSION_DECISION_MESSAGE_MAX_LENGTH} characters.`,
  );

/** Admin broadcast/DM body sent as an in-app notification. */
export const adminMessageBodySchema = z
  .string({ error: "Write a message." })
  .trim()
  .min(ADMIN_MESSAGE_MIN_LENGTH, `Message must be at least ${ADMIN_MESSAGE_MIN_LENGTH} characters.`)
  .max(ADMIN_MESSAGE_MAX_LENGTH, `Message must be at most ${ADMIN_MESSAGE_MAX_LENGTH} characters.`);

// ---------------------------------------------------------------------------
// Ownership (instant, GitHub-free)
// ---------------------------------------------------------------------------

export const evaluateSubmissionOwnershipInputSchema = z
  .object({
    owner: z.string().min(1).max(100),
    submitterLogin: z.string().min(1).max(100),
  })
  .strict();
export type EvaluateSubmissionOwnershipInput = z.input<
  typeof evaluateSubmissionOwnershipInputSchema
>;

export interface SubmissionOwnershipResult {
  /** True only when the repository owner equals the signed-in GitHub login (case-insensitive). */
  readonly owned: boolean;
  /** Fixed user-facing message when not owned, or null when owned. */
  readonly message: string | null;
}

export const NOT_REPO_OWNER_MESSAGE = "You do not own this repository.";

/**
 * Instant GitHub-free ownership check: the repository owner must equal the
 * signed-in GitHub login. Comparison is case-insensitive. Organization-owned
 * repositories fail because a user login can never match an org owner.
 *
 * @example
 * evaluateSubmissionOwnership({ owner: "Acme", submitterLogin: "acme" }).owned === true;
 * evaluateSubmissionOwnership({ owner: "acme-labs", submitterLogin: "acme" }).message ===
 *   "You do not own this repository.";
 */
export function evaluateSubmissionOwnership(
  input: EvaluateSubmissionOwnershipInput,
): SubmissionOwnershipResult {
  const { owner, submitterLogin } = evaluateSubmissionOwnershipInputSchema.parse(input);
  const owned = owner.trim().toLowerCase() === submitterLogin.trim().toLowerCase();
  return { owned, message: owned ? null : NOT_REPO_OWNER_MESSAGE };
}

const isoDateTimeSchema = z.iso.datetime({ offset: true });

/** Normalized repository facts stored as JSON on the submission after one fetch. */
export const submissionRepoFactsSchema = z
  .object({
    githubId: z.string().regex(/^[1-9][0-9]{0,18}$/, "must be a positive decimal GitHub ID"),
    nodeId: z.string().min(1).max(200),
    fullName: z.string().min(3).max(200),
    description: z.string().max(10_000).nullable(),
    primaryLanguage: z.string().max(100).nullable(),
    topics: z.array(z.string().max(100)).max(100),
    licenseSpdx: z.string().min(1).max(100).nullable(),
    stars: nonNegativeIntegerSchema,
    forks: nonNegativeIntegerSchema,
    openIssuesCount: nonNegativeIntegerSchema,
    pushedAt: isoDateTimeSchema.nullable(),
    githubCreatedAt: isoDateTimeSchema,
    defaultBranch: z.string().min(1).max(255),
    isArchived: z.boolean(),
    isFork: z.boolean(),
    readmePresent: z.boolean(),
    readmeExcerpt: z.string().max(SUBMISSION_README_EXCERPT_MAX_LENGTH).nullable(),
    fetchedAt: isoDateTimeSchema,
  })
  .strict();
export type SubmissionRepoFacts = z.infer<typeof submissionRepoFactsSchema>;

/** Trim README text to the snapshot excerpt limit; empty/whitespace becomes null. */
export function submissionReadmeExcerpt(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (normalized.length === 0) return null;
  return normalized.slice(0, SUBMISSION_README_EXCERPT_MAX_LENGTH);
}

// ---------------------------------------------------------------------------
// Auto-gates
// ---------------------------------------------------------------------------

export const SUBMISSION_GATES = [
  "license",
  "not_archived",
  "not_fork",
  "recent_push",
  "open_issues",
  "readme",
] as const;
export type SubmissionGate = (typeof SUBMISSION_GATES)[number];

export interface SubmissionGateResult {
  readonly gate: SubmissionGate;
  readonly passed: boolean;
  /** Specific, helpful message shown to the submitter and stored as reject_reason. */
  readonly message: string;
}

/**
 * Advisory quality gate failures. Since the My repo flow these are warnings
 * for the reviewing admin only and never auto-reject a submission.
 */
export function failedSubmissionGates(
  gates: readonly SubmissionGateResult[],
): readonly SubmissionGateResult[] {
  return gates.filter((gate) => !gate.passed);
}

export interface SubmissionGateEvaluation {
  readonly passed: boolean;
  readonly results: readonly SubmissionGateResult[];
  /** Combined failure messages in gate order, or null when every gate passed. */
  readonly rejectReason: string | null;
}

export const evaluateSubmissionGatesInputSchema = z
  .object({
    facts: submissionRepoFactsSchema,
    nowMs: epochMillisecondsSchema,
  })
  .strict();
export type EvaluateSubmissionGatesInput = z.input<typeof evaluateSubmissionGatesInputSchema>;

const GATE_MESSAGES = {
  license: "No license file was found on the default branch.",
  not_archived: "The repository is archived.",
  not_fork: "The repository is a fork; submit the original upstream project instead.",
  recent_push: `No push in the last ${SUBMISSION_PUSH_WINDOW_DAYS} days (12 months).`,
  open_issues: `The repository has fewer than ${MIN_SUBMISSION_OPEN_ISSUES} open issues.`,
  readme: "No README file was found on the default branch.",
} as const;

/**
 * Evaluate the deterministic submission quality gates against one stored fact
 * snapshot. Every gate produces a result with a specific message; the combined
 * reason joins every failed message with a space so submitters know all fixes.
 *
 * @example
 * evaluateSubmissionGates({ facts, nowMs }).passed === false;
 */
export function evaluateSubmissionGates(
  input: EvaluateSubmissionGatesInput,
): SubmissionGateEvaluation {
  const { facts, nowMs } = evaluateSubmissionGatesInputSchema.parse(input);
  const pushedAtMs = facts.pushedAt === null ? null : Date.parse(facts.pushedAt);
  const recentPush = pushedAtMs !== null && pushedAtMs >= nowMs - SUBMISSION_PUSH_WINDOW_MS;
  const results: SubmissionGateResult[] = [
    {
      gate: "license",
      passed: facts.licenseSpdx !== null && facts.licenseSpdx.trim().length > 0,
      message: GATE_MESSAGES.license,
    },
    {
      gate: "not_archived",
      passed: !facts.isArchived,
      message: GATE_MESSAGES.not_archived,
    },
    {
      gate: "not_fork",
      passed: !facts.isFork,
      message: GATE_MESSAGES.not_fork,
    },
    {
      gate: "recent_push",
      passed: recentPush,
      message: GATE_MESSAGES.recent_push,
    },
    {
      gate: "open_issues",
      passed: facts.openIssuesCount >= MIN_SUBMISSION_OPEN_ISSUES,
      message: `${GATE_MESSAGES.open_issues} (${facts.openIssuesCount} found).`,
    },
    {
      gate: "readme",
      passed: facts.readmePresent && facts.readmeExcerpt !== null,
      message: GATE_MESSAGES.readme,
    },
  ];
  const failed = results.filter((result) => !result.passed);
  return {
    passed: failed.length === 0,
    results,
    rejectReason: failed.length === 0 ? null : failed.map((result) => result.message).join(" "),
  };
}

// ---------------------------------------------------------------------------
// Curator manual difficulty hint
// ---------------------------------------------------------------------------

export const manualDifficultySchema = z.enum(["easy", "medium", "hard"]);
export type ManualDifficulty = z.infer<typeof manualDifficultySchema>;

/** Fixed rating used when the curator applies a manual difficulty hint. */
export function ratingForManualDifficulty(difficulty: ManualDifficulty): number {
  const parsed = manualDifficultySchema.parse(difficulty);
  return ratingSchema.parse(MANUAL_DIFFICULTY_RATINGS[parsed]);
}

/** Machine-readable rating reasons for manual-hint rows written by sync-issues. */
export function manualDifficultyReasons(difficulty: ManualDifficulty): string[] {
  const parsed = manualDifficultySchema.parse(difficulty);
  const rating = MANUAL_DIFFICULTY_RATINGS[parsed];
  return [
    `Curator manual difficulty hint "${parsed}" applied to the first issues of this repository; rating set to ${rating}.`,
  ];
}
