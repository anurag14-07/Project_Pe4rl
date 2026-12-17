import { describe, expect, it } from "vitest";
import {
  detectReciprocalPairs,
  isBurstFarming,
  type MergeEventInput,
  type ReciprocalPrInput,
} from "./antiabuse";

const NOW = 1_700_000_000_000;
const HOUR_MS = 3_600_000;

function event(userId: string, mergedAt: number): MergeEventInput {
  return { userId, mergedAt };
}

function pr(author: string, mergedBy: string): ReciprocalPrInput {
  return { author, mergedBy };
}

describe("detectReciprocalPairs", () => {
  const cases: Array<{
    name: string;
    input: ReciprocalPrInput[];
    expected: Array<{
      users: [string, string];
      firstToSecond: number;
      secondToFirst: number;
    }>;
  }> = [
    {
      name: "empty input returns no pairs",
      input: [],
      expected: [],
    },
    {
      name: "one merge in the reverse direction is not enough",
      input: [pr("alice", "bob"), pr("alice", "bob"), pr("bob", "alice")],
      expected: [],
    },
    {
      name: "two merges in each direction flag the pair at the threshold",
      input: [pr("alice", "bob"), pr("alice", "bob"), pr("bob", "alice"), pr("bob", "alice")],
      expected: [{ users: ["alice", "bob"], firstToSecond: 2, secondToFirst: 2 }],
    },
    {
      name: "counts are reported in canonical user order when author is second",
      input: [
        pr("bob", "alice"),
        pr("bob", "alice"),
        pr("bob", "alice"),
        pr("alice", "bob"),
        pr("alice", "bob"),
      ],
      expected: [{ users: ["alice", "bob"], firstToSecond: 2, secondToFirst: 3 }],
    },
    {
      name: "logins are normalized for matching and output",
      input: [pr(" Alice ", "BOB"), pr("alice", "bob"), pr("Bob", "ALICE"), pr("bob", "alice")],
      expected: [{ users: ["alice", "bob"], firstToSecond: 2, secondToFirst: 2 }],
    },
    {
      name: "self merges are ignored and do not contribute to either direction",
      input: [
        pr("alice", "alice"),
        pr("alice", "ALICE"),
        pr("alice", "bob"),
        pr("alice", "bob"),
        pr("bob", "alice"),
      ],
      expected: [],
    },
    {
      name: "multiple flagged pairs are sorted by canonical users",
      input: [
        pr("carol", "dave"),
        pr("dave", "carol"),
        pr("carol", "dave"),
        pr("dave", "carol"),
        pr("alice", "bob"),
        pr("bob", "alice"),
        pr("alice", "bob"),
        pr("bob", "alice"),
      ],
      expected: [
        { users: ["alice", "bob"], firstToSecond: 2, secondToFirst: 2 },
        { users: ["carol", "dave"], firstToSecond: 2, secondToFirst: 2 },
      ],
    },
    {
      name: "unrelated one-way merges alongside flagged pairs are ignored",
      input: [
        pr("alice", "bob"),
        pr("alice", "bob"),
        pr("bob", "alice"),
        pr("bob", "alice"),
        pr("alice", "carol"),
        pr("alice", "carol"),
        pr("carol", "alice"),
      ],
      expected: [{ users: ["alice", "bob"], firstToSecond: 2, secondToFirst: 2 }],
    },
  ];

  it.each(cases)("$name", ({ input, expected }) => {
    const result = detectReciprocalPairs(input);

    expect(
      result.map((flag) => ({
        users: flag.users,
        firstToSecond: flag.counts.firstToSecond,
        secondToFirst: flag.counts.secondToFirst,
      })),
    ).toEqual(expected);
    for (const flag of result) {
      expect(flag.reasons.length).toBeGreaterThan(0);
      expect(flag.reasons.join(" ")).toContain("minimum 2 each direction");
    }
  });

  it("rejects invalid inputs with zod", () => {
    expect(() => detectReciprocalPairs([pr("", "bob")])).toThrow();
    expect(() => detectReciprocalPairs([pr("alice", "   ")])).toThrow();
    expect(() => detectReciprocalPairs("nope" as unknown as ReciprocalPrInput[])).toThrow();
    expect(() => detectReciprocalPairs([{ author: "alice" } as ReciprocalPrInput])).toThrow();
  });
});

describe("isBurstFarming", () => {
  const cases: Array<{
    name: string;
    events: MergeEventInput[];
    now?: number;
    expected: Array<{ userId: string; mergeCount: number }>;
  }> = [
    {
      name: "empty input flags nobody",
      events: [],
      expected: [],
    },
    {
      name: "four merges in the window stay below the threshold",
      events: [
        event("alice", NOW),
        event("alice", NOW - 1),
        event("alice", NOW - 2),
        event("alice", NOW - 3),
      ],
      expected: [],
    },
    {
      name: "five merges including both inclusive window boundaries are flagged",
      events: [
        event("alice", NOW),
        event("alice", NOW - HOUR_MS),
        event("alice", NOW - 2 * HOUR_MS),
        event("alice", NOW - 3 * HOUR_MS),
        event("alice", NOW - 24 * HOUR_MS),
      ],
      expected: [{ userId: "alice", mergeCount: 5 }],
    },
    {
      name: "an event one millisecond before the window is ignored",
      events: [
        event("alice", NOW),
        event("alice", NOW - HOUR_MS),
        event("alice", NOW - 2 * HOUR_MS),
        event("alice", NOW - 3 * HOUR_MS),
        event("alice", NOW - 24 * HOUR_MS - 1),
      ],
      expected: [],
    },
    {
      name: "an event one millisecond after now is ignored as future",
      events: [
        event("alice", NOW),
        event("alice", NOW - HOUR_MS),
        event("alice", NOW - 2 * HOUR_MS),
        event("alice", NOW - 3 * HOUR_MS),
        event("alice", NOW + 1),
      ],
      expected: [],
    },
    {
      name: "six merges in the window report the full count",
      events: [
        event("alice", NOW),
        event("alice", NOW - 1),
        event("alice", NOW - 2),
        event("alice", NOW - 3),
        event("alice", NOW - 4),
        event("alice", NOW - 5),
      ],
      expected: [{ userId: "alice", mergeCount: 6 }],
    },
    {
      name: "only users at or above the threshold are flagged and output is sorted",
      events: [
        event("user-b", NOW - 1),
        event("user-b", NOW - 2),
        event("user-b", NOW - 3),
        event("user-b", NOW - 4),
        event("user-b", NOW - 5),
        event("user-a", NOW),
        event("user-a", NOW - 1),
        event("user-a", NOW - 2),
        event("user-a", NOW - 3),
        event("user-a", NOW - 4),
        event("user-c", NOW),
        event("user-c", NOW - 1),
        event("user-c", NOW - 2),
        event("user-c", NOW - 3),
      ],
      expected: [
        { userId: "user-a", mergeCount: 5 },
        { userId: "user-b", mergeCount: 5 },
      ],
    },
    {
      name: "the same timestamp repeated five times still counts as five merges",
      events: [
        event("alice", NOW),
        event("alice", NOW),
        event("alice", NOW),
        event("alice", NOW),
        event("alice", NOW),
      ],
      expected: [{ userId: "alice", mergeCount: 5 }],
    },
    {
      name: "huge epoch values use the same inclusive rolling window",
      events: [
        event("alice", Number.MAX_SAFE_INTEGER),
        event("alice", Number.MAX_SAFE_INTEGER - 1),
        event("alice", Number.MAX_SAFE_INTEGER - 2),
        event("alice", Number.MAX_SAFE_INTEGER - 3),
        event("alice", Number.MAX_SAFE_INTEGER - 4),
      ],
      now: Number.MAX_SAFE_INTEGER,
      expected: [{ userId: "alice", mergeCount: 5 }],
    },
  ];

  it.each(cases)("$name", ({ events, now, expected }) => {
    const evaluationTime = now ?? NOW;
    const result = isBurstFarming(events, evaluationTime);

    expect(result.map((flag) => ({ userId: flag.userId, mergeCount: flag.mergeCount }))).toEqual(
      expected,
    );
    for (const flag of result) {
      expect(flag.windowEnd).toBe(evaluationTime);
      expect(flag.windowStart).toBe(evaluationTime - 24 * HOUR_MS);
      expect(flag.reasons.length).toBeGreaterThan(0);
      expect(flag.reasons.join(" ")).toContain("threshold 5");
    }
  });

  it("rejects invalid inputs with zod", () => {
    expect(() => isBurstFarming([event("   ", NOW)], NOW)).toThrow();
    expect(() => isBurstFarming([event("alice", 1.5)], NOW)).toThrow();
    expect(() => isBurstFarming([event("alice", Number.NaN)], NOW)).toThrow();
    expect(() => isBurstFarming([], 1.5)).toThrow();
    expect(() => isBurstFarming("nope" as unknown as MergeEventInput[], NOW)).toThrow();
    expect(() => isBurstFarming([], "now" as unknown as number)).toThrow();
  });
});
