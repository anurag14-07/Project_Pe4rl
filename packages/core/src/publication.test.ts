import { describe, expect, it } from "vitest";
import { AI_RATING_MANUAL_REVIEW_CONFIDENCE, PROVISIONAL_GRACE_MS } from "./constants";
import {
  ISSUE_RATING_STATES,
  type IssueRatingState,
  issuePublicationEligibility,
} from "./publication";

const NOW = 1_700_000_000_000;

describe("issuePublicationEligibility", () => {
  const cases: Array<{
    name: string;
    ratingState: IssueRatingState;
    firstSyncedAtMs: number;
    nowMs: number;
    eligible: boolean;
    graceElapsed: boolean;
  }> = [
    {
      name: "rated is eligible immediately",
      ratingState: "rated",
      firstSyncedAtMs: NOW,
      nowMs: NOW + 1,
      eligible: true,
      graceElapsed: true,
    },
    {
      name: "manual_review is never eligible while fresh",
      ratingState: "manual_review",
      firstSyncedAtMs: NOW,
      nowMs: NOW + 1,
      eligible: false,
      graceElapsed: false,
    },
    {
      name: "manual_review is never eligible even after the grace period",
      ratingState: "manual_review",
      firstSyncedAtMs: NOW,
      nowMs: NOW + 365 * 24 * 3_600_000,
      eligible: false,
      graceElapsed: false,
    },
    {
      name: "pending within grace is hidden",
      ratingState: "pending",
      firstSyncedAtMs: NOW,
      nowMs: NOW + 1,
      eligible: false,
      graceElapsed: false,
    },
    {
      name: "pending at exactly 24h is still hidden (strict boundary)",
      ratingState: "pending",
      firstSyncedAtMs: NOW,
      nowMs: NOW + PROVISIONAL_GRACE_MS,
      eligible: false,
      graceElapsed: false,
    },
    {
      name: "pending after 24h + 1ms becomes eligible",
      ratingState: "pending",
      firstSyncedAtMs: NOW,
      nowMs: NOW + PROVISIONAL_GRACE_MS + 1,
      eligible: true,
      graceElapsed: true,
    },
    {
      name: "rating_failed within grace is hidden",
      ratingState: "rating_failed",
      firstSyncedAtMs: NOW,
      nowMs: NOW + 1,
      eligible: false,
      graceElapsed: false,
    },
    {
      name: "rating_failed at exactly 24h is hidden",
      ratingState: "rating_failed",
      firstSyncedAtMs: NOW,
      nowMs: NOW + PROVISIONAL_GRACE_MS,
      eligible: false,
      graceElapsed: false,
    },
    {
      name: "rating_failed after grace becomes eligible",
      ratingState: "rating_failed",
      firstSyncedAtMs: NOW,
      nowMs: NOW + PROVISIONAL_GRACE_MS + 1,
      eligible: true,
      graceElapsed: true,
    },
    {
      name: "future first-sync timestamp is treated as within grace",
      ratingState: "pending",
      firstSyncedAtMs: NOW + 60_000,
      nowMs: NOW,
      eligible: false,
      graceElapsed: false,
    },
    {
      name: "large timestamps do not overflow",
      ratingState: "rating_failed",
      firstSyncedAtMs: 0,
      nowMs: Number.MAX_SAFE_INTEGER,
      eligible: true,
      graceElapsed: true,
    },
  ];

  it.each(cases)("$name", ({ ratingState, firstSyncedAtMs, nowMs, eligible, graceElapsed }) => {
    const result = issuePublicationEligibility({ ratingState, firstSyncedAtMs, nowMs });
    expect(result.eligible).toBe(eligible);
    expect(result.graceElapsed).toBe(graceElapsed);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("accepts every documented rating state", () => {
    expect(ISSUE_RATING_STATES).toEqual(["pending", "rated", "rating_failed", "manual_review"]);
  });

  it("keeps the manual-review confidence threshold inside [0, 1]", () => {
    expect(AI_RATING_MANUAL_REVIEW_CONFIDENCE).toBeGreaterThan(0);
    expect(AI_RATING_MANUAL_REVIEW_CONFIDENCE).toBeLessThan(1);
  });

  it("validates input strictly", () => {
    expect(() =>
      issuePublicationEligibility({
        ratingState: "bogus" as never,
        firstSyncedAtMs: NOW,
        nowMs: NOW,
      }),
    ).toThrow();
    expect(() =>
      issuePublicationEligibility({
        ratingState: "rated",
        firstSyncedAtMs: 1.5,
        nowMs: NOW,
      }),
    ).toThrow();
    expect(() =>
      issuePublicationEligibility({
        ratingState: "rated",
        firstSyncedAtMs: NOW,
        nowMs: NOW,
        extra: true,
      } as never),
    ).toThrow();
  });
});
