import { describe, expect, it } from "vitest";
import {
  matchMergedPrToClaim,
  type QualificationClaim,
  type QualificationPr,
  selectQualifyingMergedPr,
} from "./qualification";

const CLAIM: QualificationClaim = {
  claimId: "claim-1",
  issueNumber: 42,
  repoFullName: "OsQuest/Example",
  claimantLogin: "Alice",
  claimedAtMs: 1_000_000,
};

function pr(overrides: Partial<QualificationPr> = {}): QualificationPr {
  return {
    nodeId: "PR_1",
    number: 7,
    url: "https://github.com/osquest/example/pull/7",
    authorLogin: "alice",
    mergedAtMs: 2_000_000,
    repoFullName: "osquest/example",
    closingIssues: [{ number: 42, repoFullName: "osquest/example" }],
    ...overrides,
  };
}

describe("matchMergedPrToClaim", () => {
  it("qualifies a matching merged PR case-insensitively", () => {
    const result = matchMergedPrToClaim({ claim: CLAIM, pr: pr() });
    expect(result.qualifies).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("accepts a merge at exactly the claim time", () => {
    expect(
      matchMergedPrToClaim({ claim: CLAIM, pr: pr({ mergedAtMs: CLAIM.claimedAtMs }) }).qualifies,
    ).toBe(true);
  });

  it("treats a null closing-issue repository as the PR repository fallback", () => {
    const result = matchMergedPrToClaim({
      claim: CLAIM,
      pr: pr({ closingIssues: [{ number: 42, repoFullName: null }] }),
    });
    expect(result.qualifies).toBe(true);
  });

  const rejects: Array<{ name: string; input: Partial<QualificationPr>; reasonPart: string }> = [
    {
      name: "wrong author",
      input: { authorLogin: "mallory" },
      reasonPart: "does not match claimant",
    },
    {
      name: "deleted author account",
      input: { authorLogin: null },
      reasonPart: "deleted account",
    },
    {
      name: "wrong repository",
      input: { repoFullName: "other/example" },
      reasonPart: "does not match claimed repository",
    },
    {
      name: "merged before claim",
      input: { mergedAtMs: CLAIM.claimedAtMs - 1 },
      reasonPart: "before the claim time",
    },
    {
      name: "closes a different issue",
      input: { closingIssues: [{ number: 43, repoFullName: "osquest/example" }] },
      reasonPart: "closingIssuesReferences does not include",
    },
    {
      name: "closes same-numbered issue in another repository",
      input: { closingIssues: [{ number: 42, repoFullName: "other/example" }] },
      reasonPart: "closingIssuesReferences does not include",
    },
    {
      name: "closes no issues",
      input: { closingIssues: [] },
      reasonPart: "closingIssuesReferences does not include",
    },
  ];

  it.each(rejects)("rejects $name", ({ input, reasonPart }) => {
    const result = matchMergedPrToClaim({ claim: CLAIM, pr: pr(input) });
    expect(result.qualifies).toBe(false);
    expect(result.reasons.some((reason) => reason.includes(reasonPart))).toBe(true);
  });

  it("qualifies when one of several closing issues matches", () => {
    const result = matchMergedPrToClaim({
      claim: CLAIM,
      pr: pr({
        closingIssues: [
          { number: 10, repoFullName: "osquest/example" },
          { number: 42, repoFullName: "osquest/example" },
          { number: 99, repoFullName: "other/example" },
        ],
      }),
    });
    expect(result.qualifies).toBe(true);
  });

  it("reports every failed rule at once", () => {
    const result = matchMergedPrToClaim({
      claim: CLAIM,
      pr: pr({
        authorLogin: "mallory",
        repoFullName: "other/example",
        mergedAtMs: 1,
        closingIssues: [],
      }),
    });
    expect(result.qualifies).toBe(false);
    expect(result.reasons).toHaveLength(4);
  });

  it("validates input strictly", () => {
    expect(() =>
      matchMergedPrToClaim({
        claim: { ...CLAIM, claimedAtMs: 1.5 },
        pr: pr(),
      }),
    ).toThrow();
    expect(() =>
      matchMergedPrToClaim({
        claim: { ...CLAIM, issueNumber: 0 },
        pr: pr(),
      }),
    ).toThrow();
  });
});

describe("selectQualifyingMergedPr", () => {
  it("returns null when nothing qualifies", () => {
    const result = selectQualifyingMergedPr({
      claim: CLAIM,
      pullRequests: [pr({ authorLogin: "mallory" })],
    });
    expect(result.selected).toBeNull();
    expect(result.matches).toHaveLength(1);
  });

  it("selects the earliest qualifying PR and ignores non-qualifying ones", () => {
    const later = pr({ nodeId: "PR_later", number: 9, mergedAtMs: 3_000_000 });
    const earlier = pr({ nodeId: "PR_earlier", number: 8, mergedAtMs: 2_000_000 });
    const wrongAuthor = pr({
      nodeId: "PR_bad",
      number: 10,
      mergedAtMs: 1_500_000,
      authorLogin: "mallory",
    });
    const result = selectQualifyingMergedPr({
      claim: CLAIM,
      pullRequests: [later, wrongAuthor, earlier],
    });
    expect(result.selected?.nodeId).toBe("PR_earlier");
  });

  it("breaks merge-time ties by node id deterministically", () => {
    const left = pr({ nodeId: "PR_b", mergedAtMs: 2_000_000 });
    const right = pr({ nodeId: "PR_a", mergedAtMs: 2_000_000 });
    expect(
      selectQualifyingMergedPr({ claim: CLAIM, pullRequests: [left, right] }).selected?.nodeId,
    ).toBe("PR_a");
  });
});
