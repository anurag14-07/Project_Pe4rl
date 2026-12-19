import { z } from "zod";
import { PROVISIONAL_GRACE_MS } from "./constants";
import { epochMillisecondsSchema } from "./types";

/** Issue rating lifecycle persisted in `issues.rating_state`. */
export const ISSUE_RATING_STATES = ["pending", "rated", "rating_failed", "manual_review"] as const;
export type IssueRatingState = (typeof ISSUE_RATING_STATES)[number];
export const issueRatingStateSchema = z.enum(ISSUE_RATING_STATES);

export const issuePublicationEligibilityInputSchema = z
  .object({
    ratingState: issueRatingStateSchema,
    firstSyncedAtMs: epochMillisecondsSchema,
    nowMs: epochMillisecondsSchema,
  })
  .strict();

export type IssuePublicationEligibilityInput = z.input<
  typeof issuePublicationEligibilityInputSchema
>;

export interface IssuePublicationEligibilityResult {
  /** True when the issue may appear on public pages and in claim lookups. */
  readonly eligible: boolean;
  /** True when pending/rating_failed rows have passed the provisional grace. */
  readonly graceElapsed: boolean;
  readonly reasons: string[];
}

/**
 * Pure public issue eligibility policy.
 *
 * - `rated`: eligible immediately.
 * - `manual_review`: never eligible (hidden until resolved).
 * - `pending` / `rating_failed`: provisional; eligible only after the issue was
 *   first synced strictly more than PROVISIONAL_GRACE_HOURS (24h) ago, so an
 *   AI outage or failed rating cannot hide issues forever or freeze claims.
 *
 * @example
 * issuePublicationEligibility({
 *   ratingState: "pending",
 *   firstSyncedAtMs: 0,
 *   nowMs: 25 * 3_600_000,
 * }).eligible === true;
 */
export function issuePublicationEligibility(
  input: IssuePublicationEligibilityInput,
): IssuePublicationEligibilityResult {
  const parsed = issuePublicationEligibilityInputSchema.parse(input);
  if (parsed.ratingState === "rated") {
    return {
      eligible: true,
      graceElapsed: true,
      reasons: ["Rating is final; the issue is publicly eligible."],
    };
  }
  if (parsed.ratingState === "manual_review") {
    return {
      eligible: false,
      graceElapsed: false,
      reasons: ["Rating is flagged for manual review and is hidden from public pages."],
    };
  }
  const ageMs = parsed.nowMs - parsed.firstSyncedAtMs;
  if (ageMs > PROVISIONAL_GRACE_MS) {
    return {
      eligible: true,
      graceElapsed: true,
      reasons: [
        `Rating state "${parsed.ratingState}" is provisional, but the ${PROVISIONAL_GRACE_MS / 3_600_000}h grace period has elapsed.`,
      ],
    };
  }
  return {
    eligible: false,
    graceElapsed: false,
    reasons: [
      `Rating state "${parsed.ratingState}" is provisional and within the ${PROVISIONAL_GRACE_MS / 3_600_000}h grace period.`,
    ],
  };
}
