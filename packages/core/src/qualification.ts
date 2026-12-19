import { z } from "zod";
import { epochMillisecondsSchema, loginSchema, nonEmptyTextSchema } from "./types";

/**
 * Pure qualification rules for matching a user's merged pull requests to a
 * claim. The worker polls userMergedPullRequests (public PRs authored by the
 * claimant) and passes normalized facts here; no I/O happens in this package.
 *
 * A PR qualifies only when ALL hold:
 * 1. merged (every candidate fact is already merged; mergedAt is required),
 * 2. author login equals the claimant's login (case-insensitive),
 * 3. it appears in closingIssuesReferences of the claimed issue,
 * 4. merged at or after the claim time,
 * 5. repository matches the claimed issue's repository (case-insensitive).
 *
 * Documented fallback: GitHub may omit the repository on a closing issue
 * reference (`repoFullName: null`). Since the PR itself must be in the claimed
 * issue's repository, a null closing-reference repository is treated as the
 * PR's repository (which must equal the claimed repository). A non-null
 * different repository never matches, even if the issue number happens to
 * collide across repositories.
 */

const positiveIntSchema = z.number().int().positive();

export const qualificationClaimSchema = z
  .object({
    claimId: nonEmptyTextSchema,
    issueNumber: positiveIntSchema,
    repoFullName: nonEmptyTextSchema,
    claimantLogin: loginSchema,
    claimedAtMs: epochMillisecondsSchema,
  })
  .strict();

export type QualificationClaim = z.infer<typeof qualificationClaimSchema>;

export const qualificationClosingIssueSchema = z
  .object({
    number: positiveIntSchema,
    /** Null when GitHub omitted the repository; treated as the PR's repository. */
    repoFullName: nonEmptyTextSchema.nullable(),
  })
  .strict();

export const qualificationPrSchema = z
  .object({
    nodeId: nonEmptyTextSchema,
    number: positiveIntSchema,
    url: nonEmptyTextSchema,
    authorLogin: loginSchema.nullable(),
    mergedAtMs: epochMillisecondsSchema,
    repoFullName: nonEmptyTextSchema,
    closingIssues: z.array(qualificationClosingIssueSchema),
  })
  .strict();

export type QualificationPr = z.infer<typeof qualificationPrSchema>;

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

export interface PrClaimMatchResult {
  readonly qualifies: boolean;
  readonly reasons: string[];
}

export const prClaimMatchInputSchema = z
  .object({
    claim: qualificationClaimSchema,
    pr: qualificationPrSchema,
  })
  .strict();

export type PrClaimMatchInput = z.input<typeof prClaimMatchInputSchema>;

/**
 * Decide whether one merged PR qualifies for one claim. All failed rules are
 * reported in `reasons` so audits can see why a PR was skipped.
 *
 * @example
 * matchMergedPrToClaim({
 *   claim: {
 *     claimId: "claim-1",
 *     issueNumber: 42,
 *     repoFullName: "osquest/example",
 *     claimantLogin: "alice",
 *     claimedAtMs: 1_000,
 *   },
 *   pr: {
 *     nodeId: "PR_1",
 *     number: 7,
 *     url: "https://github.com/osquest/example/pull/7",
 *     authorLogin: "alice",
 *     mergedAtMs: 2_000,
 *     repoFullName: "osquest/example",
 *     closingIssues: [{ number: 42, repoFullName: "osquest/example" }],
 *   },
 * }).qualifies === true;
 */
export function matchMergedPrToClaim(input: PrClaimMatchInput): PrClaimMatchResult {
  const { claim, pr } = prClaimMatchInputSchema.parse(input);
  const reasons: string[] = [];

  const claimRepo = normalize(claim.repoFullName);
  const prRepo = normalize(pr.repoFullName);

  if (pr.authorLogin === null || normalize(pr.authorLogin) !== normalize(claim.claimantLogin)) {
    reasons.push(
      `PR author ${pr.authorLogin === null ? "(deleted account)" : `"${pr.authorLogin}"`} does not match claimant "${claim.claimantLogin}".`,
    );
  }

  if (prRepo !== claimRepo) {
    reasons.push(
      `PR repository "${pr.repoFullName}" does not match claimed repository "${claim.repoFullName}".`,
    );
  }

  if (pr.mergedAtMs < claim.claimedAtMs) {
    reasons.push(`PR was merged at ${pr.mergedAtMs}, before the claim time ${claim.claimedAtMs}.`);
  }

  const closesClaimedIssue = pr.closingIssues.some(
    (reference) =>
      reference.number === claim.issueNumber &&
      (reference.repoFullName === null || normalize(reference.repoFullName) === claimRepo),
  );
  if (!closesClaimedIssue) {
    reasons.push(
      `PR closingIssuesReferences does not include ${claim.repoFullName}#${claim.issueNumber}.`,
    );
  }

  return { qualifies: reasons.length === 0, reasons };
}

export const selectQualifyingMergedPrInputSchema = z
  .object({
    claim: qualificationClaimSchema,
    pullRequests: z.array(qualificationPrSchema),
  })
  .strict();

export type SelectQualifyingMergedPrInput = z.input<typeof selectQualifyingMergedPrInputSchema>;

export interface QualifyingPrSelection {
  /** Earliest qualifying PR by merge time (ties broken by node id for determinism). */
  readonly selected: QualificationPr | null;
  readonly matches: ReadonlyArray<{
    readonly pr: QualificationPr;
    readonly result: PrClaimMatchResult;
  }>;
  readonly reasons: string[];
}

/**
 * Pick the first merged PR that qualifies for a claim. When several PRs
 * qualify, the earliest merged one wins; ties are broken deterministically by
 * node id so repeated verification runs always choose the same PR.
 *
 * @example
 * selectQualifyingMergedPr({ claim, pullRequests: [] }).selected === null;
 */
export function selectQualifyingMergedPr(
  input: SelectQualifyingMergedPrInput,
): QualifyingPrSelection {
  const { claim, pullRequests } = selectQualifyingMergedPrInputSchema.parse(input);
  const matches = pullRequests.map((pr) => ({
    pr,
    result: matchMergedPrToClaim({ claim, pr }),
  }));
  const qualifying = matches
    .filter((entry) => entry.result.qualifies)
    .map((entry) => entry.pr)
    .sort((left, right) => {
      if (left.mergedAtMs !== right.mergedAtMs) {
        return left.mergedAtMs - right.mergedAtMs;
      }
      if (left.nodeId < right.nodeId) {
        return -1;
      }
      if (left.nodeId > right.nodeId) {
        return 1;
      }
      return 0;
    });
  const selected = qualifying[0] ?? null;
  const reasons =
    selected === null
      ? ["No merged PR qualified for this claim."]
      : [`Selected PR ${selected.nodeId} (#${selected.number}) merged at ${selected.mergedAtMs}.`];
  return { selected, matches, reasons };
}
