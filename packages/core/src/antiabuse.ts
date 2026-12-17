import { z } from "zod";
import {
  BURST_FLAG_MERGE_COUNT,
  BURST_WINDOW_MS,
  RECIPROCAL_MIN_MERGES_PER_DIRECTION,
} from "./constants";
import { epochMillisecondsSchema, loginSchema, nonEmptyTextSchema } from "./types";

export const reciprocalPrSchema = z.object({
  author: loginSchema,
  mergedBy: loginSchema,
});

export type ReciprocalPrInput = z.infer<typeof reciprocalPrSchema>;
export const detectReciprocalPairsInputSchema = z.array(reciprocalPrSchema);

export interface ReciprocalPairCounts {
  firstToSecond: number;
  secondToFirst: number;
}

export interface ReciprocalPairFlag {
  users: [string, string];
  counts: ReciprocalPairCounts;
  reasons: string[];
}

function normalizeLogin(login: string): string {
  return login.trim().toLowerCase();
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/**
 * Find pairs of users who repeatedly merge each other's PRs. Logins are
 * normalized case-insensitively, self-merges are ignored, and both directions
 * must reach the configured minimum merge count. Results are sorted by the
 * canonical user pair so callers get stable output.
 *
 * @example
 * detectReciprocalPairs([
 *   { author: "alice", mergedBy: "bob" },
 *   { author: "alice", mergedBy: "bob" },
 *   { author: "bob", mergedBy: "alice" },
 *   { author: "bob", mergedBy: "alice" },
 * ]).length === 1;
 */
export function detectReciprocalPairs(prs: ReciprocalPrInput[]): ReciprocalPairFlag[] {
  const parsed = detectReciprocalPairsInputSchema.parse(prs);
  const directed = new Map<string, Map<string, number>>();

  for (const pr of parsed) {
    const author = normalizeLogin(pr.author);
    const merger = normalizeLogin(pr.mergedBy);
    if (author === merger) {
      continue;
    }
    const targets = directed.get(author) ?? new Map<string, number>();
    targets.set(merger, (targets.get(merger) ?? 0) + 1);
    directed.set(author, targets);
  }

  const seen = new Set<string>();
  const flagged: ReciprocalPairFlag[] = [];

  for (const [author, targets] of directed) {
    for (const [merger, firstCount] of targets) {
      if (firstCount < RECIPROCAL_MIN_MERGES_PER_DIRECTION) {
        continue;
      }
      const reverseCount = directed.get(merger)?.get(author) ?? 0;
      if (reverseCount < RECIPROCAL_MIN_MERGES_PER_DIRECTION) {
        continue;
      }

      const users: [string, string] = author < merger ? [author, merger] : [merger, author];
      const pairKey = JSON.stringify(users);
      if (seen.has(pairKey)) {
        continue;
      }
      seen.add(pairKey);

      const counts: ReciprocalPairCounts =
        users[0] === author
          ? { firstToSecond: firstCount, secondToFirst: reverseCount }
          : { firstToSecond: reverseCount, secondToFirst: firstCount };

      flagged.push({
        users,
        counts,
        reasons: [
          `"${users[0]}" authored ${counts.firstToSecond} PR(s) merged by "${users[1]}"; "${users[1]}" authored ${counts.secondToFirst} PR(s) merged by "${users[0]}" (minimum ${RECIPROCAL_MIN_MERGES_PER_DIRECTION} each direction).`,
        ],
      });
    }
  }

  flagged.sort((left, right) => {
    const byFirst = compareText(left.users[0], right.users[0]);
    return byFirst !== 0 ? byFirst : compareText(left.users[1], right.users[1]);
  });

  return flagged;
}

export const mergeEventSchema = z.object({
  userId: nonEmptyTextSchema,
  mergedAt: epochMillisecondsSchema,
});

export type MergeEventInput = z.infer<typeof mergeEventSchema>;

export const isBurstFarmingArgsSchema = z.tuple([
  z.array(mergeEventSchema),
  epochMillisecondsSchema,
]);

export interface BurstFarmingFlag {
  userId: string;
  mergeCount: number;
  windowStart: number;
  windowEnd: number;
  reasons: string[];
}

/**
 * Flag users with an abnormal merge rate inside the inclusive rolling window
 * `[now - 24h, now]`. Events after `now` are ignored. Output is sorted by user
 * id so repeated calls produce identical results.
 *
 * @example
 * const now = 1_700_000_000_000;
 * isBurstFarming([
 *   { userId: "u1", mergedAt: now - 1_000 },
 *   { userId: "u1", mergedAt: now - 2_000 },
 *   { userId: "u1", mergedAt: now - 3_000 },
 *   { userId: "u1", mergedAt: now - 4_000 },
 *   { userId: "u1", mergedAt: now },
 * ], now)[0]?.mergeCount === 5;
 */
export function isBurstFarming(events: MergeEventInput[], now: number): BurstFarmingFlag[] {
  const [parsedEvents, parsedNow] = isBurstFarmingArgsSchema.parse([events, now]);
  const windowStart = parsedNow - BURST_WINDOW_MS;
  const counts = new Map<string, number>();

  for (const event of parsedEvents) {
    if (event.mergedAt < windowStart || event.mergedAt > parsedNow) {
      continue;
    }
    counts.set(event.userId, (counts.get(event.userId) ?? 0) + 1);
  }

  const flagged: BurstFarmingFlag[] = [];
  for (const [userId, mergeCount] of counts) {
    if (mergeCount < BURST_FLAG_MERGE_COUNT) {
      continue;
    }
    flagged.push({
      userId,
      mergeCount,
      windowStart,
      windowEnd: parsedNow,
      reasons: [
        `User "${userId}" merged ${mergeCount} PR(s) in the inclusive window [${windowStart}, ${parsedNow}] (threshold ${BURST_FLAG_MERGE_COUNT}).`,
      ],
    });
  }

  flagged.sort((left, right) => compareText(left.userId, right.userId));
  return flagged;
}
