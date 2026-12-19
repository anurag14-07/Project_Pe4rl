import { describe, expect, it } from "vitest";
import { type ReverseAwardInput, reverseAward } from "./reversal";

const baseReversal: ReverseAwardInput = {
  points: 30,
  reason: "merged_pr",
  prNodeId: "PR_kwDOExample",
  prUrl: "https://github.com/osquest/example/pull/12",
  cause: "reverted",
};

function reversal(overrides: Partial<ReverseAwardInput>): ReverseAwardInput {
  return { ...baseReversal, ...overrides };
}

describe("reverseAward", () => {
  const cases: Array<{
    name: string;
    input: ReverseAwardInput;
    expectedPoints: number;
    expectedClaimId: string | null;
    expectedOriginalEventId: string | null;
  }> = [
    {
      name: "reverts a merged PR award into negative points",
      input: reversal({}),
      expectedPoints: -30,
      expectedClaimId: null,
      expectedOriginalEventId: null,
    },
    {
      name: "zero points reverse to positive zero, never -0",
      input: reversal({ points: 0 }),
      expectedPoints: 0,
      expectedClaimId: null,
      expectedOriginalEventId: null,
    },
    {
      name: "reverts a bonus award",
      input: reversal({ points: 15, reason: "bonus" }),
      expectedPoints: -15,
      expectedClaimId: null,
      expectedOriginalEventId: null,
    },
    {
      name: "reverts an adjustment for a force-closed PR",
      input: reversal({ points: 7, reason: "adjustment", cause: "force_closed" }),
      expectedPoints: -7,
      expectedClaimId: null,
      expectedOriginalEventId: null,
    },
    {
      name: "copies optional claim and original event ids",
      input: reversal({ claimId: "claim-123", originalEventId: "event-456" }),
      expectedPoints: -30,
      expectedClaimId: "claim-123",
      expectedOriginalEventId: "event-456",
    },
    {
      name: "normalizes explicit null optional ids to null",
      input: reversal({ claimId: null, originalEventId: null }),
      expectedPoints: -30,
      expectedClaimId: null,
      expectedOriginalEventId: null,
    },
    {
      name: "handles a negative original adjustment by reversing its magnitude",
      input: reversal({ points: -20, reason: "adjustment" }),
      expectedPoints: -20,
      expectedClaimId: null,
      expectedOriginalEventId: null,
    },
    {
      name: "handles a one point award",
      input: reversal({ points: 1 }),
      expectedPoints: -1,
      expectedClaimId: null,
      expectedOriginalEventId: null,
    },
    {
      name: "handles the largest safe integer award",
      input: reversal({ points: Number.MAX_SAFE_INTEGER }),
      expectedPoints: -Number.MAX_SAFE_INTEGER,
      expectedClaimId: null,
      expectedOriginalEventId: null,
    },
  ];

  it.each(cases)("$name", ({ input, expectedPoints, expectedClaimId, expectedOriginalEventId }) => {
    const result = reverseAward(input);

    expect(result.points).toBe(expectedPoints);
    expect(Object.is(result.points, -0)).toBe(false);
    expect(result.reason).toBe("revert");
    expect(result.prNodeId).toBe(input.prNodeId);
    expect(result.prUrl).toBe(input.prUrl);
    expect(result.claimId).toBe(expectedClaimId);
    expect(result.meta.kind).toBe("reversal");
    expect(result.meta.cause).toBe(input.cause);
    expect(result.meta.originalReason).toBe(input.reason);
    expect(result.meta.originalPoints).toBe(input.points);
    expect(result.meta.originalEventId).toBe(expectedOriginalEventId);
    expect(result.meta.note).toContain(input.cause);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("explains the reversal cause and resulting ledger entry", () => {
    const result = reverseAward(reversal({ cause: "force_closed" }));

    expect(result.reasons.join(" ")).toContain("force_closed");
    expect(result.reasons.join(" ")).toContain("30");
    expect(result.reasons.join(" ")).toContain("-30");
  });

  it("reverses a reopened closing issue with the reopened cause", () => {
    const result = reverseAward(reversal({ cause: "reopened" }));
    expect(result.points).toBe(-30);
    expect(result.meta.cause).toBe("reopened");
    expect(result.reason).toBe("revert");
  });

  it("trims non-empty text fields", () => {
    const result = reverseAward(reversal({ prNodeId: "  PR_1  ", claimId: "  claim-1  " }));

    expect(result.prNodeId).toBe("PR_1");
    expect(result.claimId).toBe("claim-1");
  });

  it("rejects invalid inputs with zod", () => {
    expect(() => reverseAward(reversal({ points: 1.5 }))).toThrow();
    expect(() => reverseAward(reversal({ prNodeId: "   " }))).toThrow();
    expect(() => reverseAward(reversal({ prUrl: "" }))).toThrow();
    expect(() => reverseAward(reversal({ reason: "revert" as never }))).toThrow();
    expect(() => reverseAward(reversal({ cause: "closed" as never }))).toThrow();
    expect(() => reverseAward(reversal({ claimId: "  " }))).toThrow();
    expect(() => reverseAward(reversal({ originalEventId: "" }))).toThrow();
  });
});
