import { describe, expect, it } from "vitest";
import { type ClassifyIssueInput, classifyIssue, finalRating, tierForRating } from "./difficulty";
import golden from "./fixtures/difficulty-golden.json" with { type: "json" };

interface DifficultyGoldenCase {
  id: string;
  title: string;
  input: ClassifyIssueInput;
  expected: {
    rating: number;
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

describe("tierForRating", () => {
  it.each([
    { rating: 100, tier: "easy" as const },
    { rating: 500, tier: "easy" as const },
    { rating: 800, tier: "easy" as const },
    { rating: 900, tier: "medium" as const },
    { rating: 1300, tier: "medium" as const },
    { rating: 1600, tier: "medium" as const },
    { rating: 1700, tier: "hard" as const },
    { rating: 2200, tier: "hard" as const },
    { rating: 3000, tier: "hard" as const },
  ])("maps $rating to $tier", ({ rating, tier }) => {
    expect(tierForRating(rating)).toBe(tier);
  });

  it.each([0, 99, 150, 850, 1650, 3100, -100, 600.5, Number.NaN])(
    "rejects invalid rating %s",
    (rating) => {
      expect(() => tierForRating(rating)).toThrow();
    },
  );
});

describe("classifyIssue", () => {
  const cases: Array<{
    name: string;
    input: ClassifyIssueInput;
    expectedRating: number;
    expectedTier: "easy" | "medium" | "hard";
    expectedSource: "manual" | "label" | "heuristic";
    expectedScore: number;
  }> = [
    {
      name: "no signals scores zero and maps to 500 (easy)",
      input: issue({}),
      expectedRating: 500,
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "comments below threshold (9) score zero",
      input: issue({ commentsCount: 9 }),
      expectedRating: 500,
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "comments at threshold (10) add one point and map to 800 (easy)",
      input: issue({ commentsCount: 10 }),
      expectedRating: 800,
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "age below threshold (179 days) scores zero",
      input: issue({ ageDays: 179 }),
      expectedRating: 500,
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "age at threshold (180 days) adds one point",
      input: issue({ ageDays: 180 }),
      expectedRating: 800,
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "body exactly 100 chars is not vague",
      input: issue({ bodyLength: 100 }),
      expectedRating: 500,
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "body under 100 chars is vague and adds one point",
      input: issue({ bodyLength: 99 }),
      expectedRating: 800,
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "mentioned files below threshold (2) score zero",
      input: issue({ mentionedFilesCount: 2 }),
      expectedRating: 500,
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "mentioned files at threshold (3) add one point",
      input: issue({ mentionedFilesCount: 3 }),
      expectedRating: 800,
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "score of 2 maps to 1300 (medium)",
      input: issue({ commentsCount: 10, ageDays: 180 }),
      expectedRating: 1300,
      expectedTier: "medium",
      expectedSource: "heuristic",
      expectedScore: 2,
    },
    {
      name: "score of 3 maps to 1800 (hard)",
      input: issue({ commentsCount: 10, ageDays: 180, bodyLength: 99 }),
      expectedRating: 1800,
      expectedTier: "hard",
      expectedSource: "heuristic",
      expectedScore: 3,
    },
    {
      name: "score of 4 maps to 2200 (hard)",
      input: issue({
        commentsCount: 50,
        ageDays: 500,
        bodyLength: 0,
        mentionedFilesCount: 5,
      }),
      expectedRating: 2200,
      expectedTier: "hard",
      expectedSource: "heuristic",
      expectedScore: 4,
    },
    {
      name: "strong easy label sets 600 even with a high heuristic score",
      input: issue({
        labels: ["Good First Issue"],
        commentsCount: 50,
        ageDays: 500,
        bodyLength: 10,
        mentionedFilesCount: 5,
      }),
      expectedRating: 600,
      expectedTier: "easy",
      expectedSource: "label",
      expectedScore: 4,
    },
    {
      name: "strong hard label sets 2000 with a zero heuristic score",
      input: issue({ labels: ["performance"] }),
      expectedRating: 2000,
      expectedTier: "hard",
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "hard label wins over easy label when both are present",
      input: issue({ labels: ["good first issue", "security"] }),
      expectedRating: 2000,
      expectedTier: "hard",
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "labels are trimmed, lowercased and whitespace-normalized",
      input: issue({ labels: ["  Good   First Issue  "] }),
      expectedRating: 600,
      expectedTier: "easy",
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "unrelated labels do not affect the heuristic",
      input: issue({ labels: ["bug", "documentation", ""] }),
      expectedRating: 500,
      expectedTier: "easy",
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "manual rating always wins over labels and heuristic",
      input: issue({
        labels: ["hard"],
        commentsCount: 50,
        ageDays: 500,
        bodyLength: 10,
        mentionedFilesCount: 5,
        manualOverride: 1000,
      }),
      expectedRating: 1000,
      expectedTier: "medium",
      expectedSource: "manual",
      expectedScore: 4,
    },
    {
      name: "manual rating can be any valid step, not only an anchor",
      input: issue({ manualOverride: 3000 }),
      expectedRating: 3000,
      expectedTier: "hard",
      expectedSource: "manual",
      expectedScore: 0,
    },
    {
      name: "null manual override falls through to label signals",
      input: issue({ labels: ["starter"], manualOverride: null }),
      expectedRating: 600,
      expectedTier: "easy",
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "explicit repo language is accepted and scores no language adjustment",
      input: issue({ repoLanguage: "TypeScript", ageDays: 180, bodyLength: 99 }),
      expectedRating: 1300,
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
      expectedRating: 500,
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
      expectedRating: 1800,
      expectedTier: "hard",
      expectedSource: "heuristic",
      expectedScore: 3,
    },
  ];

  it.each(cases)(
    "$name",
    ({ input, expectedRating, expectedTier, expectedSource, expectedScore }) => {
      const result = classifyIssue(input);

      expect(result.rating).toBe(expectedRating);
      expect(result.tier).toBe(expectedTier);
      expect(result.source).toBe(expectedSource);
      expect(result.score).toBe(expectedScore);
      expect(result.reasons.length).toBeGreaterThan(0);
    },
  );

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

  it("explains language and heuristic ratings for label decisions", () => {
    const result = classifyIssue(
      issue({
        labels: ["beginner"],
        commentsCount: 10,
        repoLanguage: "Rust",
        ageDays: 200,
      }),
    );

    expect(result.rating).toBe(600);
    expect(result.tier).toBe("easy");
    expect(result.source).toBe("label");
    expect(result.reasons.join(" ")).toContain("Language Rust adjustment: 0 point(s).");
    expect(result.reasons.join(" ")).toContain("would map to 1300");
  });

  const goldenCases = golden as DifficultyGoldenCase[];

  it("keeps 30 golden issues with at least 8 of every derived tier", () => {
    expect(goldenCases).toHaveLength(30);
    const counts = { easy: 0, medium: 0, hard: 0 };
    for (const goldenCase of goldenCases) {
      expect(goldenCase.input, goldenCase.id).toBeDefined();
      counts[goldenCase.expected.tier] += 1;
      expect(tierForRating(goldenCase.expected.rating)).toBe(goldenCase.expected.tier);
    }
    expect(counts.easy).toBeGreaterThanOrEqual(8);
    expect(counts.medium).toBeGreaterThanOrEqual(8);
    expect(counts.hard).toBeGreaterThanOrEqual(8);
  });

  it.each(goldenCases)("matches golden issue $id ($title)", (goldenCase) => {
    const result = classifyIssue(goldenCase.input);

    expect({
      rating: result.rating,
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
      classifyIssue({ ...issue({}), manualOverride: "easy" as unknown as number }),
    ).toThrow();
    expect(() => classifyIssue(issue({ manualOverride: 650 }))).toThrow();
    expect(() => classifyIssue(issue({ manualOverride: 3100 }))).toThrow();
  });
});

describe("finalRating", () => {
  it.each([
    {
      name: "uses heuristic when no AI or manual value is present",
      input: { heuristic: 600 },
      expected: { rating: 600, source: "heuristic" },
    },
    {
      name: "uses AI when it is inside the +/-400 window",
      input: { heuristic: 600, ai: 900 },
      expected: { rating: 900, source: "ai" },
    },
    {
      name: "clamps a high AI value but keeps source ai",
      input: { heuristic: 2200, ai: 3000 },
      expected: { rating: 2600, source: "ai" },
    },
    {
      name: "clamps a low AI value but keeps source ai",
      input: { heuristic: 600, ai: 100 },
      expected: { rating: 200, source: "ai" },
    },
    {
      name: "accepts an AI value exactly at +400 without clamping",
      input: { heuristic: 1200, ai: 1600 },
      expected: { rating: 1600, source: "ai" },
    },
    {
      name: "accepts an AI value exactly at -400 without clamping",
      input: { heuristic: 1200, ai: 800 },
      expected: { rating: 800, source: "ai" },
    },
    {
      name: "clamps to the global minimum near the bottom",
      input: { heuristic: 100, ai: 100 },
      expected: { rating: 100, source: "ai" },
    },
    {
      name: "manual wins over AI and is not clamped",
      input: { heuristic: 600, ai: 900, manual: 3000 },
      expected: { rating: 3000, source: "manual" },
    },
  ])("$name", ({ input, expected }) => {
    const result = finalRating(input);
    expect({ rating: result.rating, source: result.source }).toEqual(expected);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("explains clamping and never emits the reserved calibrated source", () => {
    const clamped = finalRating({ heuristic: 2200, ai: 3000 });
    expect(clamped.source).toBe("ai");
    expect(clamped.reasons.join(" ")).toContain("AI rating 3000 clamped to 2600");
    expect(clamped.reasons.join(" ")).toContain("2600");
  });

  it("validates heuristic, AI and manual ratings", () => {
    expect(() => finalRating({ heuristic: 650 })).toThrow();
    expect(() => finalRating({ heuristic: 600, ai: 3100 })).toThrow();
    expect(() => finalRating({ heuristic: 600, manual: 50 })).toThrow();
    expect(() => finalRating({ heuristic: 600, manual: null, ai: undefined })).not.toThrow();
  });
});
