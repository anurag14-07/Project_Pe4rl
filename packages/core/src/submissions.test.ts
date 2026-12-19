import { describe, expect, it } from "vitest";
import { MANUAL_DIFFICULTY_RATINGS } from "./constants";
import {
  evaluateSubmissionGates,
  manualDifficultyReasons,
  parseSubmissionRepoUrl,
  ratingForManualDifficulty,
  submissionPitchSchema,
  submissionReadmeExcerpt,
  submissionRepoFactsSchema,
} from "./submissions";

const NOW_MS = Date.parse("2026-12-20T12:00:00.000Z");

function facts(overrides: Record<string, unknown> = {}) {
  return {
    githubId: "1234567890123456789",
    nodeId: "R_kgDOExample",
    fullName: "acme/widgets",
    description: "A curated example repository",
    primaryLanguage: "TypeScript",
    topics: ["cli", "tools"],
    licenseSpdx: "MIT",
    stars: 420,
    forks: 27,
    openIssuesCount: 12,
    pushedAt: "2026-11-01T00:00:00.000Z",
    githubCreatedAt: "2024-01-01T00:00:00.000Z",
    defaultBranch: "main",
    isArchived: false,
    isFork: false,
    readmePresent: true,
    readmeExcerpt: "# Widgets\n\nA helpful CLI.",
    fetchedAt: "2026-12-20T12:00:00.000Z",
    ...overrides,
  };
}

describe("parseSubmissionRepoUrl", () => {
  it.each([
    ["https://github.com/Acme/Widgets", "acme", "widgets"],
    ["https://github.com/acme/widgets/", "acme", "widgets"],
    ["  https://github.com/Acme-Org/My.Repo_1  ", "acme-org", "my.repo_1"],
    ["https://github.com/a/b", "a", "b"],
  ])("normalizes %s", (url, owner, name) => {
    expect(parseSubmissionRepoUrl({ url })).toEqual({
      ok: true,
      value: {
        owner,
        name,
        fullName: `${owner}/${name}`,
        normalizedUrl: `https://github.com/${owner}/${name}`,
      },
    });
  });

  it.each([
    ["", "Enter a GitHub repository URL."],
    ["http://github.com/acme/widgets", "Use the format https://github.com/owner/repo."],
    ["https://www.github.com/acme/widgets", "Use the format https://github.com/owner/repo."],
    ["https://github.com/acme", "Use the format https://github.com/owner/repo."],
    ["https://github.com/acme/widgets/tree/main", "Use the format https://github.com/owner/repo."],
    [
      "https://github.com/acme/widgets?tab=readme",
      "Use the plain repository URL without a query string or fragment.",
    ],
    [
      "https://github.com/acme/widgets#readme",
      "Use the plain repository URL without a query string or fragment.",
    ],
    [
      "https://github.com/-acme/widgets",
      "The repository owner must be a valid GitHub username or organization.",
    ],
    [
      "https://github.com/ac_me/widgets",
      "The repository owner must be a valid GitHub username or organization.",
    ],
    ["https://github.com/acme/widgets.git", "The repository name is not valid."],
    ["https://github.com/acme/.", "The repository name is not valid."],
    ["https://github.com/acme/..", "The repository name is not valid."],
    ["https://github.com/acme/bad name", "The repository name is not valid."],
    ["https://github.com:443/acme/widgets", "Use the format https://github.com/owner/repo."],
  ])("rejects %s with a specific error", (url, error) => {
    expect(parseSubmissionRepoUrl({ url })).toEqual({ ok: false, error });
  });

  it("rejects a non-string input through zod", () => {
    expect(() => parseSubmissionRepoUrl({ url: 42 } as unknown as { url: string })).toThrow();
  });
});

describe("submissionPitchSchema", () => {
  it("trims and accepts 50..1500 characters", () => {
    expect(submissionPitchSchema.parse(`  ${"a".repeat(50)}  `)).toBe("a".repeat(50));
    expect(submissionPitchSchema.parse("b".repeat(1500))).toHaveLength(1500);
  });

  it("rejects short and overly long pitches", () => {
    expect(submissionPitchSchema.safeParse("too short").success).toBe(false);
    expect(submissionPitchSchema.safeParse("a".repeat(1501)).success).toBe(false);
    expect(submissionPitchSchema.safeParse("   ").success).toBe(false);
  });
});

describe("submissionReadmeExcerpt", () => {
  it("normalizes newlines, trims and caps the excerpt", () => {
    expect(submissionReadmeExcerpt(null)).toBeNull();
    expect(submissionReadmeExcerpt("   \n ")).toBeNull();
    expect(submissionReadmeExcerpt("hello\r\nworld")).toBe("hello\nworld");
    expect(submissionReadmeExcerpt("x".repeat(3000))).toHaveLength(2000);
  });
});

describe("evaluateSubmissionGates", () => {
  it("passes a healthy repository and returns every gate result", () => {
    const result = evaluateSubmissionGates({ facts: facts(), nowMs: NOW_MS });
    expect(result.passed).toBe(true);
    expect(result.rejectReason).toBeNull();
    expect(result.results.map((entry) => entry.gate)).toEqual([
      "license",
      "not_archived",
      "not_fork",
      "recent_push",
      "open_issues",
      "readme",
    ]);
    expect(result.results.every((entry) => entry.passed)).toBe(true);
  });

  it("accepts a push exactly at the 365-day boundary", () => {
    const boundary = new Date(NOW_MS - 365 * 24 * 3600 * 1000).toISOString();
    expect(
      evaluateSubmissionGates({ facts: facts({ pushedAt: boundary }), nowMs: NOW_MS }).passed,
    ).toBe(true);
    const stale = new Date(NOW_MS - 365 * 24 * 3600 * 1000 - 1).toISOString();
    expect(
      evaluateSubmissionGates({ facts: facts({ pushedAt: stale }), nowMs: NOW_MS }).passed,
    ).toBe(false);
  });

  it("fails license, archived, fork, recent push, open issues and readme with specific messages", () => {
    const result = evaluateSubmissionGates({
      facts: facts({
        licenseSpdx: null,
        isArchived: true,
        isFork: true,
        pushedAt: "2024-01-01T00:00:00.000Z",
        openIssuesCount: 2,
        readmePresent: false,
        readmeExcerpt: null,
      }),
      nowMs: NOW_MS,
    });
    expect(result.passed).toBe(false);
    expect(result.results.filter((entry) => !entry.passed)).toEqual([
      {
        gate: "license",
        passed: false,
        message: "No license file was found on the default branch.",
      },
      { gate: "not_archived", passed: false, message: "The repository is archived." },
      {
        gate: "not_fork",
        passed: false,
        message: "The repository is a fork; submit the original upstream project instead.",
      },
      {
        gate: "recent_push",
        passed: false,
        message: "No push in the last 365 days (12 months).",
      },
      {
        gate: "open_issues",
        passed: false,
        message: "The repository has fewer than 3 open issues. (2 found).",
      },
      {
        gate: "readme",
        passed: false,
        message: "No README file was found on the default branch.",
      },
    ]);
    expect(result.rejectReason).toContain("No license file");
    expect(result.rejectReason).toContain("No push in the last 365 days");
  });

  it("treats a missing pushedAt as no recent push", () => {
    const result = evaluateSubmissionGates({ facts: facts({ pushedAt: null }), nowMs: NOW_MS });
    expect(result.results.find((entry) => entry.gate === "recent_push")?.passed).toBe(false);
  });

  it("requires README text even when the presence flag is true", () => {
    const result = evaluateSubmissionGates({
      facts: facts({ readmePresent: true, readmeExcerpt: null }),
      nowMs: NOW_MS,
    });
    expect(result.results.find((entry) => entry.gate === "readme")?.passed).toBe(false);
  });

  it("validates the facts snapshot and now timestamp", () => {
    expect(() =>
      evaluateSubmissionGates({ facts: facts({ githubId: "not-a-number" }), nowMs: NOW_MS }),
    ).toThrow();
    expect(() => submissionRepoFactsSchema.parse(facts({ stars: -1 }))).toThrow();
  });
});

describe("manual difficulty hints", () => {
  it("maps each hint to its fixed rating and reason", () => {
    expect(ratingForManualDifficulty("easy")).toBe(600);
    expect(ratingForManualDifficulty("medium")).toBe(1000);
    expect(ratingForManualDifficulty("hard")).toBe(2000);
    for (const difficulty of ["easy", "medium", "hard"] as const) {
      expect(ratingForManualDifficulty(difficulty)).toBe(MANUAL_DIFFICULTY_RATINGS[difficulty]);
      expect(manualDifficultyReasons(difficulty)[0]).toContain(difficulty);
    }
    expect(() => ratingForManualDifficulty("extreme" as "easy")).toThrow();
  });
});
