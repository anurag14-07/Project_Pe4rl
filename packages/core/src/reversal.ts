import { z } from "zod";
import { REVERSAL_LEDGER_REASON, REVERSAL_SIGN } from "./constants";
import {
  integerSchema,
  nonEmptyTextSchema,
  REVERSAL_CAUSES,
  REVERSIBLE_POINT_REASONS,
  type ReversalCause,
  type ReversiblePointReason,
} from "./types";

export const reverseAwardInputSchema = z.object({
  points: integerSchema,
  reason: z.enum(REVERSIBLE_POINT_REASONS),
  prNodeId: nonEmptyTextSchema,
  prUrl: nonEmptyTextSchema,
  claimId: nonEmptyTextSchema.nullish(),
  originalEventId: nonEmptyTextSchema.nullish(),
  cause: z.enum(REVERSAL_CAUSES),
});

export type ReverseAwardInput = z.infer<typeof reverseAwardInputSchema>;

export interface ReversalMeta {
  kind: "reversal";
  cause: ReversalCause;
  originalReason: ReversiblePointReason;
  originalPoints: number;
  originalEventId: string | null;
  note: string;
}

export interface ReverseAwardResult {
  points: number;
  reason: typeof REVERSAL_LEDGER_REASON;
  prNodeId: string;
  prUrl: string;
  claimId: string | null;
  meta: ReversalMeta;
  reasons: string[];
}

/**
 * Build the append-only ledger row that reverses a previous award for a
 * reverted or force-closed PR. Reversals are new negative rows; nothing is
 * updated or deleted. Zero points stay zero (never `-0`).
 *
 * @example
 * reverseAward({
 *   points: 30,
 *   reason: "merged_pr",
 *   prNodeId: "PR_kwDOExample",
 *   prUrl: "https://github.com/osquest/example/pull/12",
 *   cause: "reverted",
 * }).points === -30;
 */
export function reverseAward(input: ReverseAwardInput): ReverseAwardResult {
  const parsed = reverseAwardInputSchema.parse(input);

  const magnitude = Math.abs(parsed.points);
  const points = magnitude === 0 ? 0 : magnitude * REVERSAL_SIGN;
  const note = `Reversed original ${parsed.reason} award (${parsed.points} points) due to ${parsed.cause}.`;

  return {
    points,
    reason: REVERSAL_LEDGER_REASON,
    prNodeId: parsed.prNodeId,
    prUrl: parsed.prUrl,
    claimId: parsed.claimId ?? null,
    meta: {
      kind: "reversal",
      cause: parsed.cause,
      originalReason: parsed.reason,
      originalPoints: parsed.points,
      originalEventId: parsed.originalEventId ?? null,
      note,
    },
    reasons: [
      `Reversal cause: ${parsed.cause}.`,
      `Original ${parsed.reason} award of ${parsed.points} points becomes a ledger entry of ${points} points.`,
      note,
    ],
  };
}
