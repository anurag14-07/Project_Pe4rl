import { describe, expect, it } from "vitest";
import {
  DAYS_PER_WEEK,
  DECORATION_CATALOG,
  DECORATION_EARLY_BIRD_MS,
  DECORATION_HARD_RATING_MIN,
  type DecorationMerge,
  decorationByKey,
  evaluateDecorations,
  MS_PER_DAY,
} from "./index";

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
const LISTED_AT = Date.UTC(2026, 0, 1, 0, 0, 0);

function merge(overrides: Partial<DecorationMerge> = {}): DecorationMerge {
  return {
    points: 50,
    createdAtMs: NOW - MS_PER_DAY,
    repoKey: "org/repo",
    language: "TypeScript",
    repoStars: 500,
    repoListedAtMs: LISTED_AT,
    ratingAtClaim: 700,
    ...overrides,
  };
}

function keys(partial: {
  totalPoints?: number;
  merges?: DecorationMerge[];
  nowMs?: number;
}): string[] {
  return evaluateDecorations({
    totalPoints: partial.totalPoints ?? 0,
    merges: partial.merges ?? [],
    nowMs: partial.nowMs ?? NOW,
  }).awardedKeys;
}

describe("decoration catalog", () => {
  it("has unique keys, SVG assets and covers every rule output", () => {
    const catalogKeys = DECORATION_CATALOG.map((decoration) => decoration.key);
    expect(new Set(catalogKeys).size).toBe(catalogKeys.length);
    for (const decoration of DECORATION_CATALOG) {
      expect(decoration.assetRef.endsWith(".svg")).toBe(true);
      expect(decoration.name.length).toBeGreaterThan(0);
      expect(decoration.description.length).toBeGreaterThan(0);
    }
    expect(decorationByKey("first_merge")?.kind).toBe("badge");
    expect(decorationByKey("frame_legend")?.kind).toBe("frame");
    expect(decorationByKey("name_effect_legend")?.kind).toBe("name_effect");
    expect(decorationByKey("does_not_exist")).toBeNull();

    const unlocked = keys({ totalPoints: 100_000, merges: [merge()] });
    for (const key of unlocked) {
      expect(catalogKeys).toContain(key);
    }
  });
});

describe("evaluateDecorations merge-count rules", () => {
  it("awards first_merge at one merge and not at zero", () => {
    expect(keys({ merges: [] })).toEqual([]);
    expect(keys({ merges: [merge()] })).toContain("first_merge");
    for (let count = 0; count < 4; count += 1) {
      expect(keys({ merges: Array.from({ length: count }, () => merge()) })).not.toContain(
        "five_merges",
      );
    }
    expect(keys({ merges: Array.from({ length: 4 }, () => merge()) })).not.toContain("five_merges");
    expect(keys({ merges: Array.from({ length: 5 }, () => merge()) })).toContain("five_merges");
    expect(keys({ merges: Array.from({ length: 9 }, () => merge()) })).not.toContain("ten_merges");
    expect(keys({ merges: Array.from({ length: 10 }, () => merge()) })).toContain("ten_merges");
  });
});

describe("evaluateDecorations streak rules", () => {
  function weeklyEvents(weeks: number): DecorationMerge[] {
    const monday = Date.UTC(2026, 0, 5, 0, 0, 0);
    return Array.from({ length: weeks }, (_, index) =>
      merge({
        createdAtMs: monday + index * DAYS_PER_WEEK * MS_PER_DAY,
        repoKey: `org/repo-${index}`,
      }),
    );
  }

  it("awards streak badges at 4 and 12 consecutive active UTC weeks", () => {
    expect(keys({ merges: weeklyEvents(3), nowMs: Date.UTC(2026, 0, 25) })).not.toContain(
      "weekly_streak_4",
    );
    const four = keys({ merges: weeklyEvents(4), nowMs: Date.UTC(2026, 1, 1) });
    expect(four).toContain("weekly_streak_4");
    expect(four).not.toContain("weekly_streak_12");

    const twelve = keys({ merges: weeklyEvents(12), nowMs: Date.UTC(2026, 3, 1) });
    expect(twelve).toContain("weekly_streak_4");
    expect(twelve).toContain("weekly_streak_12");
  });

  it("uses the best streak so a later gap does not remove progress", () => {
    const monday = Date.UTC(2026, 0, 5, 0, 0, 0);
    const events = weeklyEvents(4);
    const broken = [
      ...events,
      merge({
        createdAtMs: monday + 10 * DAYS_PER_WEEK * MS_PER_DAY,
        repoKey: "org/late",
      }),
    ];
    expect(keys({ merges: broken, nowMs: Date.UTC(2026, 2, 20) })).toContain("weekly_streak_4");
  });
});

describe("evaluateDecorations language, size, difficulty and early-bird rules", () => {
  it("counts distinct non-empty languages case-insensitively", () => {
    const four = ["TypeScript", "Rust", "Python", "Go", "typescript", " ", null].map((language) =>
      merge({ language }),
    );
    expect(keys({ merges: four })).not.toContain("polyglot_5");
    const five = [...four, merge({ language: "Java" })];
    expect(keys({ merges: five })).toContain("polyglot_5");
  });

  it("requires a repo strictly under 100 stars for helped_small_repo", () => {
    expect(keys({ merges: [merge({ repoStars: 100 })] })).not.toContain("helped_small_repo");
    expect(keys({ merges: [merge({ repoStars: null })] })).not.toContain("helped_small_repo");
    expect(keys({ merges: [merge({ repoStars: 99 })] })).toContain("helped_small_repo");
    expect(keys({ merges: [merge({ repoStars: 0 })] })).toContain("helped_small_repo");
  });

  it("awards hard_hitter only for three hard issues at the band boundary", () => {
    const easy = merge({ ratingAtClaim: DECORATION_HARD_RATING_MIN - 10 });
    const hard = merge({ ratingAtClaim: DECORATION_HARD_RATING_MIN });
    expect(keys({ merges: [hard, hard, easy] })).not.toContain("hard_hitter");
    expect(keys({ merges: [hard, hard, hard] })).toContain("hard_hitter");
    expect(keys({ merges: [hard, hard, merge({ ratingAtClaim: null })] })).not.toContain(
      "hard_hitter",
    );
  });

  it("awards early_bird only when the user's first merge is inside the first 100 listed days", () => {
    const inside = LISTED_AT + DECORATION_EARLY_BIRD_MS;
    expect(
      keys({ merges: [merge({ createdAtMs: LISTED_AT, repoListedAtMs: LISTED_AT })] }),
    ).toContain("early_bird");
    expect(keys({ merges: [merge({ createdAtMs: inside, repoListedAtMs: LISTED_AT })] })).toContain(
      "early_bird",
    );
    expect(
      keys({ merges: [merge({ createdAtMs: inside + 1, repoListedAtMs: LISTED_AT })] }),
    ).not.toContain("early_bird");
    expect(
      keys({ merges: [merge({ createdAtMs: LISTED_AT - 1, repoListedAtMs: LISTED_AT })] }),
    ).not.toContain("early_bird");
    expect(keys({ merges: [merge({ repoListedAtMs: null })] })).not.toContain("early_bird");
  });

  it("uses the earliest merge per repo for early_bird", () => {
    const early = merge({ createdAtMs: LISTED_AT + MS_PER_DAY, repoKey: "org/early" });
    const late = merge({
      createdAtMs: LISTED_AT + DECORATION_EARLY_BIRD_MS + MS_PER_DAY,
      repoKey: "org/early",
    });
    expect(keys({ merges: [late, early] })).toContain("early_bird");
    const lateFirst = merge({
      createdAtMs: LISTED_AT + DECORATION_EARLY_BIRD_MS + MS_PER_DAY,
      repoKey: "org/late",
    });
    const insideSecond = merge({
      createdAtMs: LISTED_AT + MS_PER_DAY,
      repoKey: "org/late",
    });
    // Chronological earliest merge decides even when rows are passed out of order.
    expect(keys({ merges: [lateFirst, insideSecond] })).toContain("early_bird");
  });
});

describe("evaluateDecorations tier decorations", () => {
  it("awards frame and name-effect decorations at their milestone thresholds", () => {
    expect(keys({ totalPoints: 199 })).not.toContain("frame_kindled");
    expect(keys({ totalPoints: 200 })).toContain("frame_kindled");
    expect(keys({ totalPoints: 500 })).toContain("frame_blazing");
    expect(keys({ totalPoints: 3999 })).not.toContain("frame_luminary");
    expect(keys({ totalPoints: 4000 })).toContain("frame_luminary");
    expect(keys({ totalPoints: 7499 })).not.toContain("name_effect_starforged");
    expect(keys({ totalPoints: 7500 })).toContain("name_effect_starforged");
    expect(keys({ totalPoints: 19_999 })).not.toContain("frame_legend");
    const top = keys({ totalPoints: 20_000 });
    expect(top).toContain("frame_legend");
    expect(top).toContain("name_effect_legend");
  });

  it("is deterministic and returns diagnostics for unlocks", () => {
    const input = {
      totalPoints: 500,
      merges: [merge(), merge({ language: "Rust" })],
      nowMs: NOW,
    };
    const first = evaluateDecorations(input);
    const second = evaluateDecorations(input);
    expect(second).toEqual(first);
    expect(first.reasons.length).toBeGreaterThan(0);
    expect(first.awardedKeys).toEqual(
      DECORATION_CATALOG.map((decoration) => decoration.key).filter((key) =>
        first.awardedKeys.includes(key),
      ),
    );
  });

  it("validates input at the boundary", () => {
    expect(() =>
      evaluateDecorations({
        totalPoints: 1.5,
        merges: [],
        nowMs: NOW,
      }),
    ).toThrow();
    expect(() =>
      evaluateDecorations({
        totalPoints: 0,
        merges: [merge({ repoStars: -1 })],
        nowMs: NOW,
      }),
    ).toThrow();
  });
});
