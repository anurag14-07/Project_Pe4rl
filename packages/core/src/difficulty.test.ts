import { describe, expect, it } from "vitest";
import {
  AI_RATING_REASON_MAX_LENGTH,
  RATING_MAX,
  RATING_MIN,
  RATING_RANGES,
  RATING_STEP,
} from "./constants";
import {
  aiRatingOutputSchema,
  type ClassifyIssueInput,
  classifyIssue,
  finalRating,
  normalizeAiRating,
  parseAiRatingOutput,
  stripSingleJsonFence,
} from "./difficulty";
import golden from "./fixtures/difficulty-golden.json" with { type: "json" };
import { ratingSchema } from "./types";

interface RatingGoldenCase {
  id: string;
  title: string;
  input: ClassifyIssueInput;
  expected: {
    rating: number;
    source: "manual" | "label" | "heuristic";
    score: number;
  };
}

const baseIssue: ClassifyIssueInput = {
  title: "Generic issue",
  body: null,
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

describe("rating scale constants", () => {
  it("is 500..2500 in steps of 10 with contiguous filter ranges", () => {
    expect(RATING_MIN).toBe(500);
    expect(RATING_MAX).toBe(2500);
    expect(RATING_STEP).toBe(10);
    expect(RATING_RANGES.map((range) => range.key)).toEqual([
      "500-700",
      "701-1000",
      "1001-1300",
      "1301-1600",
      "1601-2000",
      "2001-2500",
    ]);
    expect(RATING_RANGES[0]?.min).toBe(RATING_MIN);
    expect(RATING_RANGES.at(-1)?.max).toBe(RATING_MAX);
    for (let index = 1; index < RATING_RANGES.length; index += 1) {
      expect(RATING_RANGES[index]?.min).toBe((RATING_RANGES[index - 1]?.max ?? 0) + 1);
    }
  });
});

describe("classifyIssue", () => {
  const cases: Array<{
    name: string;
    input: ClassifyIssueInput;
    expectedRating: number;
    expectedSource: "manual" | "label" | "heuristic";
    expectedScore: number;
  }> = [
    {
      name: "no signals scores zero and maps to 700",
      input: issue({}),
      expectedRating: 700,
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "comments below threshold (9) score zero",
      input: issue({ commentsCount: 9 }),
      expectedRating: 700,
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "comments at threshold (10) add one point and map to 1000",
      input: issue({ commentsCount: 10 }),
      expectedRating: 1000,
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "age below threshold (179 days) scores zero",
      input: issue({ ageDays: 179 }),
      expectedRating: 700,
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "age at threshold (180 days) adds one point",
      input: issue({ ageDays: 180 }),
      expectedRating: 1000,
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "body exactly 100 chars is not vague",
      input: issue({ bodyLength: 100 }),
      expectedRating: 700,
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "body under 100 chars is vague and adds one point",
      input: issue({ bodyLength: 99 }),
      expectedRating: 1000,
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "mentioned files below threshold (2) score zero",
      input: issue({ mentionedFilesCount: 2 }),
      expectedRating: 700,
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "mentioned files at threshold (3) add one point",
      input: issue({ mentionedFilesCount: 3 }),
      expectedRating: 1000,
      expectedSource: "heuristic",
      expectedScore: 1,
    },
    {
      name: "score of 2 maps to 1300",
      input: issue({ commentsCount: 10, ageDays: 180 }),
      expectedRating: 1300,
      expectedSource: "heuristic",
      expectedScore: 2,
    },
    {
      name: "score of 3 maps to 1600",
      input: issue({ commentsCount: 10, ageDays: 180, bodyLength: 99 }),
      expectedRating: 1600,
      expectedSource: "heuristic",
      expectedScore: 3,
    },
    {
      name: "score of 4 maps to 2000",
      input: issue({
        commentsCount: 50,
        ageDays: 500,
        bodyLength: 0,
        mentionedFilesCount: 5,
      }),
      expectedRating: 2000,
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
      expectedSource: "label",
      expectedScore: 4,
    },
    {
      name: "strong hard label sets 2000 with a zero heuristic score",
      input: issue({ labels: ["performance"] }),
      expectedRating: 2000,
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "hard label wins over easy label when both are present",
      input: issue({ labels: ["good first issue", "security"] }),
      expectedRating: 2000,
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "labels are trimmed, lowercased and whitespace-normalized",
      input: issue({ labels: ["  Good   First Issue  "] }),
      expectedRating: 600,
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "unrelated labels do not affect the heuristic",
      input: issue({ labels: ["bug", "maintenance", ""] }),
      expectedRating: 700,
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
      expectedSource: "manual",
      expectedScore: 4,
    },
    {
      name: "manual rating can be any valid step, not only an anchor",
      input: issue({ manualOverride: 2500 }),
      expectedRating: 2500,
      expectedSource: "manual",
      expectedScore: 0,
    },
    {
      name: "null manual override falls through to label signals",
      input: issue({ labels: ["starter"], manualOverride: null }),
      expectedRating: 600,
      expectedSource: "label",
      expectedScore: 0,
    },
    {
      name: "explicit repo language is accepted and scores no language adjustment",
      input: issue({ repoLanguage: "TypeScript", ageDays: 180, bodyLength: 99 }),
      expectedRating: 1300,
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
      expectedRating: 700,
      expectedSource: "heuristic",
      expectedScore: 0,
    },
    {
      name: "huge counts remain deterministic and classify as the top anchor",
      input: issue({
        commentsCount: Number.MAX_SAFE_INTEGER,
        ageDays: 1_000_000_000,
        bodyLength: Number.MAX_SAFE_INTEGER,
        mentionedFilesCount: Number.MAX_SAFE_INTEGER,
      }),
      expectedRating: 2000,
      expectedSource: "heuristic",
      expectedScore: 4,
    },
  ];

  it.each(cases)("$name", ({ input, expectedRating, expectedSource, expectedScore }) => {
    const result = classifyIssue(input);

    expect(result.rating).toBe(expectedRating);
    expect(result.source).toBe(expectedSource);
    expect(result.score).toBe(expectedScore);
    expect(result).not.toHaveProperty("tier");
    expect(result.reasons.length).toBeGreaterThan(0);
    expect(() => ratingSchema.parse(result.rating)).not.toThrow();
  });

  it("explains label conflicts and heuristic signals in reasons", () => {
    const result = classifyIssue(
      issue({
        labels: ["good first issue", "security"],
        commentsCount: 12,
        ageDays: 200,
      }),
    );

    const reasons = result.reasons.join(" ");
    expect(reasons).toContain("security");
    expect(reasons).toContain("hard takes precedence");
    expect(reasons).toContain("Comments 12");
    expect(reasons).toContain("Age 200 days");
    expect(reasons).not.toMatch(/\b(easy|medium|hard)\s+band\b/i);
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
    expect(result.source).toBe("label");
    expect(result.reasons.join(" ")).toContain("Language Rust adjustment: 0 point(s).");
    expect(result.reasons.join(" ")).toContain("would map to 1300");
  });

  const goldenCases = golden as RatingGoldenCase[];

  it("keeps 30 golden issues across the rating scale", () => {
    expect(goldenCases).toHaveLength(30);
    const distinctRatings = new Set<number>();
    for (const goldenCase of goldenCases) {
      expect(goldenCase.input, goldenCase.id).toBeDefined();
      expect(() => ratingSchema.parse(goldenCase.expected.rating)).not.toThrow();
      distinctRatings.add(goldenCase.expected.rating);
    }
    expect(distinctRatings.size).toBeGreaterThanOrEqual(6);
  });

  it.each(goldenCases)("matches golden issue $id ($title)", (goldenCase) => {
    const result = classifyIssue({ ...goldenCase.input, title: goldenCase.title });

    expect({
      rating: result.rating,
      source: result.source,
      score: result.score,
    }).toEqual(goldenCase.expected);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("scores a trivial title with a very short body at -1 and suppresses the vague-body signal", () => {
    const result = classifyIssue(
      issue({ title: "Typo in X", body: "x".repeat(40), bodyLength: 40 }),
    );

    expect(result.rating).toBe(500);
    expect(result.source).toBe("heuristic");
    expect(result.score).toBe(-1);
    expect(result.reasons.join(" ")).toContain('Trivial signal (title keyword "Typo")');
    expect(result.reasons.join(" ")).not.toContain("Body length 40");
  });

  it("keeps the trivial signal additive and offsettable", () => {
    const result = classifyIssue(
      issue({
        title: "Typo in X",
        body: "x".repeat(40),
        bodyLength: 40,
        labels: ["feature request"],
      }),
    );

    expect(result.rating).toBe(700);
    expect(result.score).toBe(0);
    expect(result.reasons.join(" ")).toContain("Feature label signal(s) matched: feature request");
  });

  it.each([
    "Fix typo in parser",
    "Fix typos in parser",
    "Update readme",
    "Update readmes",
    "Renamed parser option",
    "Comment cleanup",
    "Commented code",
    "Bump dependencies",
    "Bumped dependencies",
    "Link check",
    "Linked examples",
    "Grammar fixes",
    "Documentation update",
    "Docs link",
    "Comment system crashes on save",
  ])("matches trivial title keyword in %s", (title) => {
    const result = classifyIssue(issue({ title }));
    expect(result.score).toBe(-1);
    expect(result.rating).toBe(500);
  });

  it.each([
    "Linking error in build",
    "hyperlink support",
    "Commentary on parser",
    "Commenting on issue",
    "Bumpy road",
    "Document parser",
    "Renaming is disabled",
  ])("does not false-match trivial keyword in %s", (title) => {
    const result = classifyIssue(issue({ title }));
    expect(result.score).toBe(0);
    expect(result.rating).toBe(700);
  });

  it("applies docs labels only in the heuristic path and preserves precedence", () => {
    const heuristic = classifyIssue(issue({ labels: ["documentation"] }));
    expect(heuristic).toMatchObject({ rating: 500, score: -1, source: "heuristic" });

    const easy = classifyIssue(issue({ labels: ["documentation", "good first issue"] }));
    expect(easy).toMatchObject({ rating: 600, score: -1, source: "label" });

    const hard = classifyIssue(issue({ labels: ["documentation", "security"] }));
    expect(hard).toMatchObject({ rating: 2000, source: "label" });

    const manual = classifyIssue(issue({ labels: ["documentation"], manualOverride: 900 }));
    expect(manual).toMatchObject({ rating: 900, source: "manual" });
  });

  it.each(["enhancement", "feature", "feature request", "Feature   Request"])(
    "adds one heuristic point for the %s label",
    (label) => {
      const result = classifyIssue(issue({ labels: [label] }));
      expect(result).toMatchObject({ rating: 1000, score: 1, source: "heuristic" });
      expect(result.reasons.join(" ")).toContain("Feature label signal(s) matched");
    },
  );

  it("adds a point at body length 1500 but not at 1499", () => {
    expect(classifyIssue(issue({ bodyLength: 1499 }))).toMatchObject({ score: 0, rating: 700 });
    const long = classifyIssue(issue({ bodyLength: 1500 }));
    expect(long).toMatchObject({ score: 1, rating: 1000 });
    expect(long.reasons.join(" ")).toContain("Body length 1500 >= 1500: +1.");
  });

  it.each([
    ["Python", 'Traceback (most recent call last):\n  File "app.py", line 10, in main\n    run()'],
    [
      "JavaScript",
      "TypeError: boom\n    at run (/app/src/index.js:12:3)\n    at Object.<anonymous> (/app/src/index.js:20:1)",
    ],
    [
      "Java",
      'Exception in thread "main" java.lang.IllegalStateException: boom\n    at com.example.App.run(App.java:12)\n    at com.example.App.main(App.java:20)',
    ],
    [
      "C#",
      "System.InvalidOperationException: boom\n   at Example.Service.Run() in C:\\src\\Service.cs:line 12\n   at Example.Program.Main() in C:\\src\\Program.cs:line 20",
    ],
    ["Rust", "thread 'main' panicked at src/main.rs:2:5:\nboom"],
    ["Rust backtrace", "stack backtrace:\n   0: std::panicking::begin_panic\n   1: app::main"],
  ])("recognises a %s stack trace", (_language, body) => {
    const result = classifyIssue(issue({ body }));
    expect(result).toMatchObject({ score: 1, rating: 1000 });
    expect(result.reasons.join(" ")).toContain("stack trace detected");
  });

  it("does not treat prose or a single frame as a stack trace", () => {
    expect(classifyIssue(issue({ body: "Here is the stack trace I saw." })).score).toBe(0);
    expect(classifyIssue(issue({ body: "    at run (/app/src/index.js:12:3)" })).score).toBe(0);
  });

  it("counts only complete fenced code blocks and requires at least two", () => {
    const twoComplete = "```ts\nconst a = 1;\n```\n```js\nconst b = 2;\n```";
    const twoTilde = "~~~\na\n~~~\n~~~\nb\n~~~";
    const oneCompletePlusUnclosed = "```ts\nconst a = 1;\n```\n```js\nconst b = 2;";
    const inline = "Use ```foo``` and ```bar``` inline";

    const counted = classifyIssue(issue({ body: twoComplete }));
    expect(counted).toMatchObject({ score: 1, rating: 1000 });
    expect(counted.reasons.join(" ")).toContain("2 complete fenced code blocks detected");
    expect(classifyIssue(issue({ body: twoTilde })).score).toBe(1);
    expect(classifyIssue(issue({ body: oneCompletePlusUnclosed })).score).toBe(0);
    expect(classifyIssue(issue({ body: inline })).score).toBe(0);
  });

  it("adds only one point when both a stack trace and code blocks are present", () => {
    const body =
      'Traceback (most recent call last):\n  File "app.py", line 10, in main\n```py\nx\n```\n```py\ny\n```';
    const result = classifyIssue(issue({ body }));
    expect(result).toMatchObject({ score: 1, rating: 1000 });
    expect(result.reasons.join(" ")).toContain("stack trace detected");
    expect(result.reasons.join(" ")).toContain("2 complete fenced code blocks detected");
  });

  it("caps the total heuristic score at 4 and explains every fired signal", () => {
    const body = [
      'Traceback (most recent call last):\n  File "app.py", line 10, in main',
      "```py\nx\n```",
      "```py\ny\n```",
    ].join("\n");
    const result = classifyIssue(
      issue({
        body,
        bodyLength: 1600,
        commentsCount: 10,
        ageDays: 180,
        mentionedFilesCount: 3,
        labels: ["enhancement"],
      }),
    );

    expect(result).toMatchObject({ score: 4, rating: 2000, source: "heuristic" });
    const reasons = result.reasons.join(" ");
    expect(reasons).toContain("Comments 10");
    expect(reasons).toContain("Age 180 days");
    expect(reasons).toContain("Mentioned files 3");
    expect(reasons).toContain("Body length 1600");
    expect(reasons).toContain("Text signal");
    expect(reasons).toContain("Feature label");
    expect(reasons).toContain("capped at 4");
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
    expect(() => classifyIssue(issue({ manualOverride: 655 }))).toThrow();
    expect(() => classifyIssue(issue({ manualOverride: 450 }))).toThrow();
    expect(() => classifyIssue(issue({ manualOverride: 2510 }))).toThrow();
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
      name: "keeps the label fallback source when given",
      input: { heuristic: 600, fallbackSource: "label" as const },
      expected: { rating: 600, source: "label" },
    },
    {
      name: "uses AI when present",
      input: { heuristic: 600, ai: 900 },
      expected: { rating: 900, source: "ai" },
    },
    {
      name: "AI wins over heuristic without a delta cap",
      input: { heuristic: 500, ai: 2400 },
      expected: { rating: 2400, source: "ai" },
    },
    {
      name: "manual wins over AI",
      input: { heuristic: 600, ai: 900, manual: 2500 },
      expected: { rating: 2500, source: "manual" },
    },
    {
      name: "manual wins over heuristic and label fallback",
      input: { heuristic: 600, manual: 1500, fallbackSource: "label" as const },
      expected: { rating: 1500, source: "manual" },
    },
  ])("$name", ({ input, expected }) => {
    const result = finalRating(input);
    expect({ rating: result.rating, source: result.source }).toEqual(expected);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("never emits the reserved calibrated source", () => {
    for (const input of [
      { heuristic: 700 },
      { heuristic: 700, ai: 1200 },
      { heuristic: 700, ai: 1200, manual: 610 },
    ]) {
      expect(finalRating(input).source).not.toBe("calibrated");
    }
  });

  it("validates heuristic, AI and manual ratings", () => {
    expect(() => finalRating({ heuristic: 655 })).toThrow();
    expect(() => finalRating({ heuristic: 600, ai: 2600 })).toThrow();
    expect(() => finalRating({ heuristic: 600, ai: 905 })).toThrow();
    expect(() => finalRating({ heuristic: 600, manual: 490 })).toThrow();
    expect(() => finalRating({ heuristic: 600, manual: null, ai: undefined })).not.toThrow();
  });
});

describe("AI rating output", () => {
  it("parses a valid output object", () => {
    const output = aiRatingOutputSchema.parse({
      rating: 1140,
      reason: "Touches one module but requires API design.",
      confidence: 0.82,
    });
    expect(output.rating).toBe(1140);
    expect(output.reason).toContain("API design");
    expect(output.confidence).toBe(0.82);
  });

  it.each([
    ["missing rating", { reason: "x", confidence: 0.5 }],
    ["non-numeric rating", { rating: "900", reason: "x", confidence: 0.5 }],
    ["blank reason", { rating: 900, reason: "   ", confidence: 0.5 }],
    [
      "reason too long",
      { rating: 900, reason: "x".repeat(AI_RATING_REASON_MAX_LENGTH + 1), confidence: 0.5 },
    ],
    ["confidence below 0", { rating: 900, reason: "x", confidence: -0.01 }],
    ["confidence above 1", { rating: 900, reason: "x", confidence: 1.01 }],
    ["extra property", { rating: 900, reason: "x", confidence: 0.5, extra: true }],
    ["null", null],
  ])("rejects invalid output: %s", (_name, invalid) => {
    expect(() => aiRatingOutputSchema.parse(invalid)).toThrow();
  });

  it("accepts out-of-range and non-step numbers at parse time", () => {
    expect(aiRatingOutputSchema.parse({ rating: 2501, reason: "x", confidence: 0 }).rating).toBe(
      2501,
    );
    expect(aiRatingOutputSchema.parse({ rating: 300, reason: "x", confidence: 1 }).rating).toBe(
      300,
    );
    expect(aiRatingOutputSchema.parse({ rating: 854, reason: "x", confidence: 0.5 }).rating).toBe(
      854,
    );
  });

  it.each([
    { input: 500, expected: 500 },
    { input: 700, expected: 700 },
    { input: 1140, expected: 1140 },
    { input: 2500, expected: 2500 },
    { input: 854, expected: 850 },
    { input: 855, expected: 860 },
    { input: 500.4, expected: 500 },
    { input: 2499, expected: 2500 },
    { input: 0, expected: 500 },
    { input: -500, expected: 500 },
    { input: 100, expected: 500 },
    { input: 230, expected: 500 },
    { input: 2501, expected: 2500 },
    { input: 9999, expected: 2500 },
    { input: Number.MAX_SAFE_INTEGER, expected: 2500 },
  ])("normalizes $input to $expected", ({ input, expected }) => {
    expect(normalizeAiRating(input)).toBe(expected);
    expect(normalizeAiRating(input) % RATING_STEP).toBe(0);
    expect(normalizeAiRating(input)).toBeGreaterThanOrEqual(RATING_MIN);
    expect(normalizeAiRating(input)).toBeLessThanOrEqual(RATING_MAX);
  });

  it("rejects non-finite numbers when normalizing", () => {
    expect(() => normalizeAiRating(Number.NaN)).toThrow();
    expect(() => normalizeAiRating(Number.POSITIVE_INFINITY)).toThrow();
  });

  it("strips exactly one surrounding code fence and parses strict JSON", () => {
    const json = '{"rating": 1234, "reason": "ok", "confidence": 0.5}';
    expect(parseAiRatingOutput(json).rating).toBe(1234);
    expect(parseAiRatingOutput(`\`\`\`json\n${json}\n\`\`\``).rating).toBe(1234);
    expect(parseAiRatingOutput(`\`\`\`\n${json}\n\`\`\``).rating).toBe(1234);

    expect(stripSingleJsonFence(`\`\`\`json\n${json}\n\`\`\``)).toBe(json);
    expect(stripSingleJsonFence(json)).toBe(json);

    expect(() => parseAiRatingOutput(`\`\`\`\`json\n${json}\n\`\`\`\``)).toThrow();
    expect(() =>
      parseAiRatingOutput(`\`\`\`json\n\`\`\`\`json\n${json}\n\`\`\`\`\n\`\`\``),
    ).toThrow();
    expect(() => parseAiRatingOutput(`Sure: ${json}`)).toThrow();
    expect(() => parseAiRatingOutput(`${json} Thanks`)).toThrow();
    expect(() => parseAiRatingOutput(`\`\`\`json\n${json}`)).toThrow();
  });
});
