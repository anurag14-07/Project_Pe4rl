import { describe, expect, it } from "vitest";
import { claimRatingGate, isClaimExpired } from "./claims";
import {
  CLAIM_EXPIRY_DAYS,
  CLAIM_EXPIRY_MS,
  PROVISIONAL_GRACE_HOURS,
  PROVISIONAL_GRACE_MS,
} from "./constants";

const NOW = 1_700_000_000_000;
const SOURCES = ["heuristic", "label", "manual", "ai", "calibrated"] as const;

describe("claimRatingGate", () => {
  const cases: Array<{
    name: string;
    ratingSource: (typeof SOURCES)[number];
    aiRatingEnabled: boolean;
    firstSyncedAtMs: number;
    nowMs: number;
    allowed: boolean;
  }> = [
    // AI enabled: only final ai/manual sources are claimable while fresh.
    {
      name: "AI enabled + fresh AI rating is allowed",
      ratingSource: "ai",
      aiRatingEnabled: true,
      firstSyncedAtMs: NOW,
      nowMs: NOW + 1_000,
      allowed: true,
    },
    {
      name: "AI enabled + fresh manual rating is allowed",
      ratingSource: "manual",
      aiRatingEnabled: true,
      firstSyncedAtMs: NOW,
      nowMs: NOW + 1_000,
      allowed: true,
    },
    {
      name: "AI enabled + fresh heuristic rating is provisional",
      ratingSource: "heuristic",
      aiRatingEnabled: true,
      firstSyncedAtMs: NOW,
      nowMs: NOW + 1_000,
      allowed: false,
    },
    {
      name: "AI enabled + fresh label rating is provisional",
      ratingSource: "label",
      aiRatingEnabled: true,
      firstSyncedAtMs: NOW,
      nowMs: NOW + 1_000,
      allowed: false,
    },
    {
      name: "AI enabled + fresh calibrated rating is provisional",
      ratingSource: "calibrated",
      aiRatingEnabled: true,
      firstSyncedAtMs: NOW,
      nowMs: NOW + 1_000,
      allowed: false,
    },
    {
      name: "AI enabled + exactly 24h grace is still provisional",
      ratingSource: "heuristic",
      aiRatingEnabled: true,
      firstSyncedAtMs: NOW,
      nowMs: NOW + PROVISIONAL_GRACE_MS,
      allowed: false,
    },
    {
      name: "AI enabled + beyond 24h grace is allowed",
      ratingSource: "heuristic",
      aiRatingEnabled: true,
      firstSyncedAtMs: NOW,
      nowMs: NOW + PROVISIONAL_GRACE_MS + 1,
      allowed: true,
    },
    {
      name: "AI enabled + label beyond grace is allowed",
      ratingSource: "label",
      aiRatingEnabled: true,
      firstSyncedAtMs: NOW,
      nowMs: NOW + PROVISIONAL_GRACE_MS + 1,
      allowed: true,
    },
    {
      name: "AI enabled + future first sync is treated as provisional",
      ratingSource: "heuristic",
      aiRatingEnabled: true,
      firstSyncedAtMs: NOW + 10_000,
      nowMs: NOW,
      allowed: false,
    },
    // AI disabled: every rating source is claimable immediately.
    ...SOURCES.map((ratingSource) => ({
      name: `AI disabled + ${ratingSource} is allowed`,
      ratingSource,
      aiRatingEnabled: false,
      firstSyncedAtMs: NOW,
      nowMs: NOW + 1_000,
      allowed: true,
    })),
  ];

  it.each(cases)("$name", ({ ratingSource, aiRatingEnabled, firstSyncedAtMs, nowMs, allowed }) => {
    const result = claimRatingGate({
      ratingSource,
      aiRatingEnabled,
      firstSyncedAtMs,
      nowMs,
    });
    expect(result.allowed).toBe(allowed);
    expect(result.ratingInProgress).toBe(!allowed);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("uses the named 24-hour grace period", () => {
    expect(PROVISIONAL_GRACE_HOURS).toBe(24);
    expect(PROVISIONAL_GRACE_MS).toBe(24 * 60 * 60 * 1000);
  });

  it.each([
    {
      name: "manual_review is rejected even after grace",
      ratingState: "manual_review" as const,
      nowMs: NOW + PROVISIONAL_GRACE_MS + 1,
      allowed: false,
      ratingInProgress: false,
    },
    {
      name: "pending within grace is provisional",
      ratingState: "pending" as const,
      nowMs: NOW + 1,
      allowed: false,
      ratingInProgress: true,
    },
    {
      name: "pending at exactly 24h is provisional (strict boundary)",
      ratingState: "pending" as const,
      nowMs: NOW + PROVISIONAL_GRACE_MS,
      allowed: false,
      ratingInProgress: true,
    },
    {
      name: "pending after grace is allowed",
      ratingState: "pending" as const,
      nowMs: NOW + PROVISIONAL_GRACE_MS + 1,
      allowed: true,
      ratingInProgress: false,
    },
    {
      name: "rating_failed within grace is provisional",
      ratingState: "rating_failed" as const,
      nowMs: NOW + 1,
      allowed: false,
      ratingInProgress: true,
    },
    {
      name: "rating_failed after grace is allowed",
      ratingState: "rating_failed" as const,
      nowMs: NOW + PROVISIONAL_GRACE_MS + 1,
      allowed: true,
      ratingInProgress: false,
    },
    {
      name: "rated falls through to the source gate when AI is enabled",
      ratingState: "rated" as const,
      nowMs: NOW + 1,
      allowed: false,
      ratingInProgress: true,
    },
  ])("$name", ({ ratingState, nowMs, allowed, ratingInProgress }) => {
    const result = claimRatingGate({
      ratingSource: "heuristic",
      aiRatingEnabled: true,
      firstSyncedAtMs: NOW,
      nowMs,
      ratingState,
    });
    expect(result.allowed).toBe(allowed);
    expect(result.ratingInProgress).toBe(ratingInProgress);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("gates pending/rating_failed by grace even when AI is disabled", () => {
    const fresh = claimRatingGate({
      ratingSource: "heuristic",
      aiRatingEnabled: false,
      firstSyncedAtMs: NOW,
      nowMs: NOW + 1,
      ratingState: "rating_failed",
    });
    expect(fresh.allowed).toBe(false);
    expect(fresh.ratingInProgress).toBe(true);
    const expired = claimRatingGate({
      ratingSource: "heuristic",
      aiRatingEnabled: false,
      firstSyncedAtMs: NOW,
      nowMs: NOW + PROVISIONAL_GRACE_MS + 1,
      ratingState: "rating_failed",
    });
    expect(expired.allowed).toBe(true);
  });

  it("validates input strictly", () => {
    expect(() =>
      claimRatingGate({
        ratingSource: "heuristic",
        aiRatingEnabled: true,
        firstSyncedAtMs: 1.5,
        nowMs: NOW,
      }),
    ).toThrow();
    expect(() =>
      claimRatingGate({
        ratingSource: "bogus" as never,
        aiRatingEnabled: true,
        firstSyncedAtMs: NOW,
        nowMs: NOW,
      }),
    ).toThrow();
  });
});

describe("isClaimExpired", () => {
  it("uses the named 30-day expiry window", () => {
    expect(CLAIM_EXPIRY_DAYS).toBe(30);
    expect(CLAIM_EXPIRY_MS).toBe(30 * 24 * 60 * 60 * 1000);
  });

  const cases: Array<{ name: string; nowMs: number; expired: boolean }> = [
    { name: "fresh claim is active", nowMs: NOW + 1_000, expired: false },
    {
      name: "one millisecond before expiry is active",
      nowMs: NOW + CLAIM_EXPIRY_MS - 1,
      expired: false,
    },
    { name: "exactly at 30 days is expired", nowMs: NOW + CLAIM_EXPIRY_MS, expired: true },
    { name: "well after 30 days is expired", nowMs: NOW + CLAIM_EXPIRY_MS * 3, expired: true },
    { name: "future claim timestamp is not expired", nowMs: NOW - 1_000, expired: false },
  ];

  it.each(cases)("$name", ({ nowMs, expired }) => {
    const result = isClaimExpired({ claimedAtMs: NOW, nowMs });
    expect(result.expired).toBe(expired);
    expect(result.ageMs).toBe(nowMs - NOW);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("validates timestamps as integers", () => {
    expect(() => isClaimExpired({ claimedAtMs: 1.5, nowMs: NOW })).toThrow();
  });
});
