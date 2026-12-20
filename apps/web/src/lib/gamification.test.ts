import { MAX_EQUIPPED_BADGES } from "@osquest/core";
import { describe, expect, it } from "vitest";
import {
  buildActivityHeatmap,
  decorationAssetUrl,
  formatPoints,
  formatSignedPoints,
  leaderboardHref,
  leaderboardPageParams,
  leaderboardQueryInput,
  ledgerReasonLabel,
  parseLeaderboardParams,
  parseNotificationMutation,
  parseProfileSettingsForm,
  parseProfileSettingsFormSearchParams,
  profileSettingsErrorMessage,
  safeNotificationHref,
  searchParamsRecord,
  tierForPoints,
} from "./gamification";

const USER_ID = "11111111-1111-4111-8111-111111111111";

describe("leaderboard params", () => {
  it("defaults to all-time and drops irrelevant filters", () => {
    expect(parseLeaderboardParams({})).toEqual({ period: "all_time" });
    expect(
      parseLeaderboardParams({ period: "all_time", month: "2026-12", language: "Rust" }),
    ).toEqual({ period: "all_time" });
    expect(parseLeaderboardParams({ period: "bogus" })).toEqual({ period: "all_time" });
  });

  it("keeps valid monthly/language/cursor values", () => {
    expect(
      parseLeaderboardParams({
        period: "monthly",
        month: "2026-01",
        language: "Rust",
        cursor: "abc",
      }),
    ).toEqual({ period: "monthly", month: "2026-01", cursor: "abc" });
    expect(
      parseLeaderboardParams({
        period: "language",
        month: "2026-01",
        language: " TypeScript ",
        cursor: "cur",
      }),
    ).toEqual({ period: "language", language: "TypeScript", cursor: "cur" });
  });

  it("drops malformed month, empty language and oversized cursors", () => {
    expect(parseLeaderboardParams({ period: "monthly", month: "2026-13" })).toEqual({
      period: "monthly",
    });
    expect(parseLeaderboardParams({ period: "language", language: "   " })).toEqual({
      period: "language",
    });
    expect(parseLeaderboardParams({ period: "monthly", cursor: "x".repeat(4097) })).toEqual({
      period: "monthly",
    });
    expect(parseLeaderboardParams({ period: "language", language: ["Rust", "Go"] })).toEqual({
      period: "language",
      language: "Rust",
    });
  });

  it("builds canonical hrefs and page params", () => {
    expect(leaderboardHref({ period: "all_time" })).toBe("/leaderboard");
    expect(leaderboardHref({ period: "monthly", month: "2026-12" })).toBe(
      "/leaderboard?period=monthly&month=2026-12",
    );
    expect(leaderboardHref({ period: "language", language: "C++" })).toBe(
      "/leaderboard?period=language&language=C%2B%2B",
    );
    expect(leaderboardHref({ period: "language", language: "Rust", cursor: "next-cursor" })).toBe(
      "/leaderboard?period=language&language=Rust&cursor=next-cursor",
    );
    expect(leaderboardPageParams({ period: "monthly", month: "2026-12" })).toEqual({
      period: "monthly",
      month: "2026-12",
    });
  });

  it("maps normalized params to the DB query input", () => {
    expect(leaderboardQueryInput({ period: "language", language: "Go" })).toEqual({
      period: "language",
      language: "Go",
      limit: 20,
    });
    expect(leaderboardQueryInput({ period: "monthly", language: "Go", cursor: "c" })).toEqual({
      period: "monthly",
      cursor: "c",
      limit: 20,
    });
  });

  it("converts URLSearchParams without overwriting the first value", () => {
    const search = new URLSearchParams("period=language&language=Rust&language=Go");
    expect(searchParamsRecord(search)).toEqual({ period: "language", language: "Rust" });
  });
});

describe("points formatting and tiers", () => {
  it("formats exact bigint values", () => {
    expect(formatPoints("123456789012345678901234567890")).toBe(
      "123,456,789,012,345,678,901,234,567,890",
    );
    expect(formatPoints(-5)).toBe("-5");
    expect(formatPoints("not-a-number")).toBe("not-a-number");
    expect(formatSignedPoints(120)).toBe("+120");
    expect(formatSignedPoints(-120)).toBe("-120");
    expect(formatSignedPoints(0)).toBe("0");
  });

  it("maps bigint totals to tiers safely", () => {
    expect(tierForPoints("0").key).toBe("tier-novice");
    expect(tierForPoints("49").name).toBe("Novice");
    expect(tierForPoints("50").name).toBe("Awakened");
    expect(tierForPoints("200").key).toBe("tier-kindled");
    expect(tierForPoints("-50").key).toBe("tier-novice");
    expect(tierForPoints("999999999999999999999999999").key).toBe("tier-legend");
    expect(tierForPoints("garbage").key).toBe("tier-novice");
  });

  it("maps asset refs to public decoration URLs", () => {
    expect(decorationAssetUrl("decorations/first-merge.svg")).toBe("/decorations/first-merge.svg");
    expect(decorationAssetUrl("/decorations/x.svg")).toBe("/decorations/x.svg");
    expect(decorationAssetUrl("other/x.svg")).toBe("/decorations/other/x.svg");
    expect(decorationAssetUrl("  ")).toBe("/decorations/missing.svg");
  });

  it("labels ledger reasons", () => {
    expect(ledgerReasonLabel("merged_pr")).toBe("Merged PR");
    expect(ledgerReasonLabel("revert")).toBe("Reversal");
    expect(ledgerReasonLabel("bonus")).toBe("Bonus");
    expect(ledgerReasonLabel("adjustment")).toBe("Adjustment");
    expect(ledgerReasonLabel("custom")).toBe("custom");
  });
});

describe("profile settings form parsing", () => {
  function form(entries: Array<[string, string]>): FormData {
    const data = new FormData();
    for (const [key, value] of entries) data.append(key, value);
    return data;
  }

  it("parses checkboxes, frame and ordered badges", () => {
    const parsed = parseProfileSettingsForm(
      form([
        ["profilePublic", "on"],
        ["frameKey", "frame_blazing"],
        ["badgeKeys", "first_merge"],
        ["badgeKeys", "five_merges"],
      ]),
    );
    expect(parsed).toEqual({
      ok: true,
      data: {
        profilePublic: true,
        emailNotifications: false,
        frameKey: "frame_blazing",
        badgeKeys: ["first_merge", "five_merges"],
      },
    });
  });

  it("treats empty frame and missing checkboxes as disabled", () => {
    const parsed = parseProfileSettingsForm(form([["frameKey", "  "]]));
    expect(parsed).toEqual({
      ok: true,
      data: {
        profilePublic: false,
        emailNotifications: false,
        frameKey: null,
        badgeKeys: [],
      },
    });
  });

  it("rejects too many badges, duplicates and oversized values", () => {
    expect(
      parseProfileSettingsForm(
        form([
          ["badgeKeys", "a"],
          ["badgeKeys", "b"],
          ["badgeKeys", "c"],
          ["badgeKeys", "d"],
        ]),
      ),
    ).toEqual({ ok: false, error: "too_many_badges" });
    expect(
      parseProfileSettingsForm(
        form([
          ["badgeKeys", "a"],
          ["badgeKeys", "a"],
        ]),
      ),
    ).toEqual({ ok: false, error: "invalid_form" });
    expect(parseProfileSettingsForm(form([["frameKey", "x".repeat(101)]]))).toEqual({
      ok: false,
      error: "invalid_form",
    });
    expect(MAX_EQUIPPED_BADGES).toBe(3);
  });

  it("maps safe profile error messages", () => {
    expect(profileSettingsErrorMessage("not_owned")).toContain("not available");
    expect(profileSettingsErrorMessage("too_many_badges")).toContain("at most 3");
    expect(profileSettingsErrorMessage("unknown")).toContain("could not be saved");
    expect(profileSettingsErrorMessage("../../etc")).toContain("could not be saved");
    expect(profileSettingsErrorMessage(null)).toBeNull();
  });
});

describe("notification mutations", () => {
  it("accepts read and read_all payloads", () => {
    expect(parseNotificationMutation({ action: "read", id: USER_ID })).toEqual({
      ok: true,
      data: { action: "read", id: USER_ID },
    });
    expect(parseNotificationMutation({ action: "read_all" })).toEqual({
      ok: true,
      data: { action: "read_all" },
    });
  });

  it("rejects unknown actions, extra keys, bad ids and non-objects", () => {
    for (const input of [
      { action: "delete", id: USER_ID },
      { action: "read", id: USER_ID, extra: true },
      { action: "read", id: "not-a-uuid" },
      { action: "read_all", id: USER_ID },
      null,
      "read_all",
      [],
    ]) {
      const parsed = parseNotificationMutation(input);
      expect(parsed.ok).toBe(false);
    }
  });
});

describe("activity heatmap", () => {
  it("builds Monday-first 365-day weeks with relative levels", () => {
    const now = new Date("2026-12-20T15:30:00.000Z");
    const heatmap = buildActivityHeatmap(
      [
        { day: "2026-12-20", count: 4 },
        { day: "2026-12-19", count: 2 },
        { day: "2026-12-18", count: 1 },
        { day: "2026-12-18", count: 1 },
        { day: "2025-12-20", count: 99 },
        { day: "2026-02-30", count: 5 },
        { day: "2026-12-21", count: 5 },
        { day: "2026-12-17", count: -2 },
      ],
      now,
    );
    expect(heatmap.startDay).toBe("2025-12-21");
    expect(heatmap.endDay).toBe("2026-12-20");
    expect(heatmap.maxCount).toBe(4);
    expect(heatmap.totalMergedPrs).toBe(8);
    expect(heatmap.weeks.length).toBeGreaterThanOrEqual(52);
    expect(heatmap.weeks.length).toBeLessThanOrEqual(54);
    for (const week of heatmap.weeks) {
      expect(week.cells).toHaveLength(7);
      expect(new Date(`${week.weekStart}T00:00:00.000Z`).getUTCDay()).toBe(1);
    }
    const lastWeek = heatmap.weeks[heatmap.weeks.length - 1];
    expect(lastWeek?.cells[6]?.day).toBe("2026-12-20");
    expect(lastWeek?.cells[6]).toMatchObject({ count: 4, level: 4, inRange: true });
    expect(lastWeek?.cells[5]).toMatchObject({ count: 2, level: 2, inRange: true });
    expect(lastWeek?.cells[4]).toMatchObject({ count: 2, level: 2, inRange: true });
    expect(lastWeek?.cells[3]).toMatchObject({ count: 0, level: 0, inRange: true });
  });

  it("handles empty activity and year boundaries deterministically", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const first = buildActivityHeatmap([], now);
    const second = buildActivityHeatmap([], now);
    expect(first).toEqual(second);
    expect(first.maxCount).toBe(0);
    expect(first.totalMergedPrs).toBe(0);
    expect(first.startDay).toBe("2025-01-02");
    expect(first.endDay).toBe("2026-01-01");
    expect(first.weeks.every((week) => week.cells.every((cell) => cell.level === 0))).toBe(true);
    const firstInRange = first.weeks.flatMap((week) => week.cells).filter((cell) => cell.inRange);
    expect(firstInRange).toHaveLength(365);
  });
});

describe("profile settings search params", () => {
  it("detects saved notices and keeps only bounded error codes", () => {
    expect(parseProfileSettingsFormSearchParams({})).toEqual({ saved: false });
    expect(parseProfileSettingsFormSearchParams({ saved: "1" })).toEqual({ saved: true });
    expect(parseProfileSettingsFormSearchParams({ saved: "true", error: " not_owned " })).toEqual({
      saved: true,
      error: "not_owned",
    });
    expect(parseProfileSettingsFormSearchParams({ saved: "0", error: "x".repeat(65) })).toEqual({
      saved: false,
    });
    expect(parseProfileSettingsFormSearchParams({ error: ["too_many_badges", "ignored"] })).toEqual(
      {
        saved: false,
        error: "too_many_badges",
      },
    );
  });
});

describe("safeNotificationHref", () => {
  it("allows only bounded relative paths without control characters or backslashes", () => {
    expect(safeNotificationHref("/points")).toBe("/points");
    expect(safeNotificationHref("  /u/octocat  ")).toBe("/u/octocat");
    expect(safeNotificationHref("https://evil.example")).toBeNull();
    expect(safeNotificationHref("//evil.example")).toBeNull();
    expect(safeNotificationHref("/\\evil.example")).toBeNull();
    expect(safeNotificationHref("/points\n")).toBeNull();
    expect(safeNotificationHref(`/${"a".repeat(512)}`)).toBeNull();
    expect(safeNotificationHref(null)).toBeNull();
    expect(safeNotificationHref("")).toBeNull();
  });
});
