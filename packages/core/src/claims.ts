import { z } from "zod";
import { CLAIM_EXPIRY_DAYS, CLAIM_EXPIRY_MS, PROVISIONAL_GRACE_MS } from "./constants";
import { issueRatingStateSchema } from "./publication";
import { epochMillisecondsSchema, ratingSourceSchema } from "./types";

export const claimRatingGateInputSchema = z.object({
  ratingSource: ratingSourceSchema,
  aiRatingEnabled: z.boolean(),
  firstSyncedAtMs: epochMillisecondsSchema,
  nowMs: epochMillisecondsSchema,
  /** When supplied, rating_state gates claims ahead of the provisional source gate. */
  ratingState: issueRatingStateSchema.optional(),
});

export type ClaimRatingGateInput = z.input<typeof claimRatingGateInputSchema>;

export interface ClaimRatingGateResult {
  /** True when the issue may be claimed at this moment. */
  readonly allowed: boolean;
  /** True when the provisional rating must finish before a claim is accepted. */
  readonly ratingInProgress: boolean;
  readonly reasons: string[];
}

/**
 * Pure claim rating gate. A claim is allowed when the issue has a final
 * rating (`ai` or `manual`), when AI rating is disabled, or when the issue was
 * first synced more than PROVISIONAL_GRACE_HOURS (24) ago so an AI outage
 * cannot freeze all claims.
 *
 * @example
 * claimRatingGate({
 *   ratingSource: "heuristic",
 *   aiRatingEnabled: true,
 *   firstSyncedAtMs: 0,
 *   nowMs: 60_000,
 * }).ratingInProgress === true;
 */
export function claimRatingGate(input: ClaimRatingGateInput): ClaimRatingGateResult {
  const parsed = claimRatingGateInputSchema.parse(input);
  if (parsed.ratingState === "manual_review") {
    return {
      allowed: false,
      ratingInProgress: false,
      reasons: ["Rating is flagged for manual review and cannot be claimed."],
    };
  }
  if (parsed.ratingState === "pending" || parsed.ratingState === "rating_failed") {
    const ageMs = parsed.nowMs - parsed.firstSyncedAtMs;
    if (ageMs > PROVISIONAL_GRACE_MS) {
      return {
        allowed: true,
        ratingInProgress: false,
        reasons: [
          `Rating state "${parsed.ratingState}" is provisional, but ${PROVISIONAL_GRACE_MS / 3_600_000}h grace has elapsed.`,
        ],
      };
    }
    return {
      allowed: false,
      ratingInProgress: true,
      reasons: [
        `Rating state "${parsed.ratingState}" is still provisional within the grace period.`,
      ],
    };
  }
  if (!parsed.aiRatingEnabled) {
    return {
      allowed: true,
      ratingInProgress: false,
      reasons: ["AI rating is disabled; all rating sources are claimable."],
    };
  }
  if (parsed.ratingSource === "ai" || parsed.ratingSource === "manual") {
    return {
      allowed: true,
      ratingInProgress: false,
      reasons: [`Rating source "${parsed.ratingSource}" is final and claimable.`],
    };
  }
  const ageMs = parsed.nowMs - parsed.firstSyncedAtMs;
  if (ageMs > PROVISIONAL_GRACE_MS) {
    return {
      allowed: true,
      ratingInProgress: false,
      reasons: [
        `Issue was first synced more than ${PROVISIONAL_GRACE_MS / 3_600_000}h ago; the provisional rating grace period has elapsed.`,
      ],
    };
  }
  return {
    allowed: false,
    ratingInProgress: true,
    reasons: [
      `Rating source "${parsed.ratingSource}" is still provisional while AI rating is enabled.`,
    ],
  };
}

export const claimExpiryInputSchema = z.object({
  claimedAtMs: epochMillisecondsSchema,
  nowMs: epochMillisecondsSchema,
});

export type ClaimExpiryInput = z.input<typeof claimExpiryInputSchema>;

/**
 * Pure claim staleness check. An active claim expires once CLAIM_EXPIRY_DAYS
 * (30) full days have elapsed since it was created. A claim timestamp in the
 * future is never expired.
 *
 * @example
 * isClaimExpired({ claimedAtMs: 0, nowMs: CLAIM_EXPIRY_MS }).expired === true;
 */
export function isClaimExpired(input: ClaimExpiryInput): {
  readonly expired: boolean;
  readonly ageMs: number;
  readonly reasons: string[];
} {
  const parsed = claimExpiryInputSchema.parse(input);
  const ageMs = parsed.nowMs - parsed.claimedAtMs;
  if (ageMs >= CLAIM_EXPIRY_MS) {
    return {
      expired: true,
      ageMs,
      reasons: [`Claim age ${ageMs}ms reached the ${CLAIM_EXPIRY_DAYS}-day expiry window.`],
    };
  }
  return {
    expired: false,
    ageMs,
    reasons: [`Claim age ${ageMs}ms is below the ${CLAIM_EXPIRY_DAYS}-day expiry window.`],
  };
}
