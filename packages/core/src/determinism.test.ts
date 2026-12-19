import { describe, expect, it } from "vitest";
import {
  awardForMergedPr,
  claimRatingGate,
  classifyIssue,
  computeStreak,
  detectReciprocalPairs,
  isBurstFarming,
  milestoneFor,
  nextMilestone,
  pointsForRating,
  reverseAward,
  trendingScore,
} from "./index";

const NOW = 1_700_000_000_000;

describe("determinism", () => {
  const calls: Array<{ name: string; run: () => unknown }> = [
    {
      name: "classifyIssue",
      run: () =>
        classifyIssue({
          labels: ["good first issue", "security"],
          commentsCount: 12,
          ageDays: 200,
          bodyLength: 80,
          repoLanguage: "TypeScript",
          mentionedFilesCount: 4,
        }),
    },
    {
      name: "pointsForRating",
      run: () => pointsForRating(2000),
    },
    {
      name: "awardForMergedPr",
      run: () =>
        awardForMergedPr({
          pointsAtClaim: 120,
          prAdditions: 10,
          prDeletions: 5,
          touchesTests: true,
          prAuthor: "contributor",
          repoOwner: "owner",
          mergedBy: "maintainer",
          repoMaintainers: ["maintainer"],
          repoStars: 500,
          repoAgeDays: 400,
          userMonthlyPointsInRepo: 0,
          monthlyRepoCap: 1200,
        }),
    },
    {
      name: "reverseAward",
      run: () =>
        reverseAward({
          points: 120,
          reason: "merged_pr",
          prNodeId: "PR_1",
          prUrl: "https://github.com/osquest/example/pull/1",
          claimId: "claim-1",
          originalEventId: "event-1",
          cause: "reverted",
        }),
    },
    {
      name: "trendingScore",
      run: () =>
        trendingScore({
          starsGained7d: 40,
          forksGained7d: 5,
          goodFirstIssueCount: 2,
          ageDays: 30,
        }),
    },
    {
      name: "milestoneFor",
      run: () => milestoneFor(250),
    },
    {
      name: "nextMilestone",
      run: () => nextMilestone(250),
    },
    {
      name: "claimRatingGate",
      run: () =>
        claimRatingGate({
          ratingSource: "heuristic",
          aiRatingEnabled: true,
          firstSyncedAtMs: NOW,
          nowMs: NOW + 1_000,
        }),
    },
    {
      name: "detectReciprocalPairs",
      run: () =>
        detectReciprocalPairs([
          { author: "alice", mergedBy: "bob" },
          { author: "alice", mergedBy: "bob" },
          { author: "bob", mergedBy: "alice" },
          { author: "bob", mergedBy: "alice" },
        ]),
    },
    {
      name: "isBurstFarming",
      run: () =>
        isBurstFarming(
          [
            { userId: "u1", mergedAt: NOW - 4 },
            { userId: "u1", mergedAt: NOW - 3 },
            { userId: "u1", mergedAt: NOW - 2 },
            { userId: "u1", mergedAt: NOW - 1 },
            { userId: "u1", mergedAt: NOW },
          ],
          NOW,
        ),
    },
    {
      name: "computeStreak",
      run: () => computeStreak([1_704_153_600_000, 1_704_240_000_000], 1_704_326_400_000),
    },
  ];

  it.each(calls)("$name returns the same result on two calls", ({ run }) => {
    const first = run();
    const second = run();

    expect(second).toEqual(first);
  });
});
