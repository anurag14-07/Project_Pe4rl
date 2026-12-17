import { describe, expect, it } from "vitest";
import { type ClassifyIssueInput, classifyIssue } from "./difficulty";
import golden from "./fixtures/difficulty-golden.json" with { type: "json" };

interface DifficultyGoldenCase {
  id: string;
  title: string;
  input: ClassifyIssueInput;
  expected: {
    tier: "easy" | "medium" | "hard";
    source: "manual" | "label" | "heuristic";
    score: number;
  };
}

const baseIssue: ClassifyIssueInput = {
  labels: [],
  commentsCount: 0,
  ageDays: 0,
  bodyLength: 500,
  repoLanguage: null,
  mentionedFilesCount: 0,
};

function issue(overrides: Partial<ClassifyIssueInput>): ClassifyIssueInput {
  return { ...baseIssue, ...overrides };
}

describe("classifyIssue", () => {
  const cases: Array<{
    name: string;
    input: ClassifyIssueInput;
    expectedTier: "easy" | "medium" | "hard";
    expectedSource: "manual" | "label" | "heuristic";
    expectedScore: number;
  }> = [
    {
      name: "no signals scores zero and is easy by heuristic",
      input: issue({}),
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "comments below threshold (9) score zero",
      input: issue({ commentsCount: 9 }),
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "comments at threshold (10) add one point",
      input: issue({ commentsCount: 10 }),
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "age below threshold (179 days) scores zero",
      input: issue({ ageDays: 179 }),
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "age at threshold (180 days) adds one point",
      input: issue({ ageDays: 180 }),
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "body exactly 100 chars is not vague",
      input: issue({ bodyLength: 100 }),
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "body under 100 chars is vague and adds one point",
      input: issue({ bodyLength: 99 }),
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "mentioned files below threshold (2) score zero",
      input: issue({ mentionedFilesCount: 2 }),
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "mentioned files at threshold (3) add one point",
      input: issue({ mentionedFilesCount: 3 }),
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "score of 2 is medium (comments and age)",
      input: issue({ commentsCount: 10, ageDays: 180 }),
      expectedTier: "medium",
      expectedSource: "heuristic",
      expectedScore: 2,
    },
    {
      name: "score of 3 is hard (comments, age and vague body)",
      input: issue({ commentsCount: 10, ageDays: 180, bodyLength: 99 }),
      expectedTier: "hard",
      expectedSource: "heuristic",
      expectedScore: 3,
    },
    {
      name: "score of 4 is hard (all four signals)",
      input: issue({
        commentsCount: 50,
        ageDays: 500,
        bodyLength: 0,
        mentionedFilesCount: 5,
      }),
      expectedTier: "hard",
      expectedSource: "heuristic",
      expectedScore: 4,
    },
    {
      name: "strong easy label wins even with a high heuristic score",
      input: issue({
        labels: ["Good First Issue"],
        commentsCount: 50,
        ageDays: 500,
        bodyLength: 10,
        mentionedFilesCount: 5,
      }),
      expectedTier: "easy",
      expectedSource: "label",
      expectedScore: 4,
    },
    {
      name: "strong hard label wins with a zero heuristic score",
      input: issue({ labels: ["performance"] }),
      expectedTier: "hard",
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "hard label wins over easy label when both are present",
      input: issue({ labels: ["good first issue", "security"] }),
      expectedTier: "hard",
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "labels are trimmed, lowercased and whitespace-normalized",
      input: issue({ labels: ["  Good   First Issue  "] }),
      expectedTier: "easy",
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "unrelated labels do not affect the heuristic",
      input: issue({ labels: ["bug", "documentation", ""] }),
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "manual override always wins over labels and heuristic",
      input: issue({
        labels: ["hard"],
        commentsCount: 50,
        ageDays: 500,
        bodyLength: 10,
        mentionedFilesCount: 5,
        manualOverride: "easy",
      }),
      expectedTier: "easy",
      expectedSource: "manual",
      expectedScore: 4,
    },
    {
      name: "null manual override falls through to label signals",
      input: issue({ labels: ["starter"], manualOverride: null }),
      expectedTier: "easy",
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "explicit repo language is accepted and scores no language adjustment",
      input: issue({ repoLanguage: "TypeScript", ageDays: 180, bodyLength: 99 }),
      expectedTier: "medium",
      expectedSource: "heuristic",
      expectedScore: 2,
    },
    {
      name: "omitted mentionedFilesCount behaves like null",
      input: {
        labels: [],
        commentsCount: 0,
        ageDays: 0,
        bodyLength: 500,
        repoLanguage: null,
      },
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "huge counts remain deterministic and classify as hard",
      input: issue({
        commentsCount: Number.MAX_SAFE_INTEGER,
        ageDays: 1_000_000_000,
        bodyLength: Number.MAX_SAFE_INTEGER,
        mentionedFilesCount: Number.MAX_SAFE_INTEGER,
      }),
      expectedTier: "hard",
      expectedSource: "heuristic",
      expectedScore: 3,
    },
  ];

  it.each(cases)("$name", ({ input, expectedTier, expectedSource, expectedScore }) => {
    const result = classifyIssue(input);

    expect(result.tier).toBe(expectedTier);
    expect(result.source).toBe(expectedSource);
    expect(result.score).toBe(expectedScore);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("explains label conflicts and heuristic signals in reasons", () => {
    const result = classifyIssue(
      issue({
        labels: ["good first issue", "security"],
        commentsCount: 12,
        ageDays: 200,
      }),
    );

    expect(result.reasons.join(" ")).toContain("security");
    expect(result.reasons.join(" ")).toContain("hard takes precedence");
    expect(result.reasons.join(" ")).toContain("Comments 12");
    expect(result.reasons.join(" ")).toContain("Age 200 days");
  });

  it("explains language and heuristic tie-breaking for label decisions", () => {
    const result = classifyIssue(
      issue({
        labels: ["beginner"],
        commentsCount: 10,
        repoLanguage: "Rust",
        ageDays: 200,
      }),
    );

    expect(result.tier).toBe("easy");
    expect(result.source).toBe("label");
    expect(result.reasons.join(" ")).toContain("Language Rust adjustment: 0 point(s).");
    expect(result.reasons.join(" ")).toContain("would map to medium");
  });

  const goldenCases = golden as DifficultyGoldenCase[];

  it("keeps 30 golden issues with at least 8 of every tier", () => {
    expect(goldenCases).toHaveLength(30);
    const counts = { easy: 0, medium: 0, hard: 0 };
    for (const goldenCase of goldenCases) {
      expect(goldenCase.input, goldenCase.id).toBeDefined();
      counts[goldenCase.expected.tier] += 1;
    }
    expect(counts.easy).toBeGreaterThanOrEqual(8);
    expect(counts.medium).toBeGreaterThanOrEqual(8);
    expect(counts.hard).toBeGreaterThanOrEqual(8);
  });

  it.each(goldenCases)("matches golden issue $id ($title)", (goldenCase) => {
    const result = classifyIssue(goldenCase.input);

    expect({
      tier: result.tier,
      source: result.source,
      score: result.score,
    }).toEqual(goldenCase.expected);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("rejects invalid inputs with zod", () => {
    expect(() => classifyIssue(issue({ commentsCount: -1 }))).toThrow();
    expect(() => classifyIssue(issue({ ageDays: Number.NaN }))).toThrow();
    expect(() => classifyIssue(issue({ ageDays: Number.POSITIVE_INFINITY }))).toThrow();
    expect(() => classifyIssue(issue({ bodyLength: 1.5 }))).toThrow();
    expect(() =>
      classifyIssue({ ...issue({}), labels: "not-an-array" as unknown as string[] }),
    ).toThrow();
    expect(() =>
      classifyIssue({ ...issue({}), manualOverride: "expert" as unknown as "easy" }),
    ).toThrow();
  });
});
