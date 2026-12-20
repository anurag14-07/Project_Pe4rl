import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import {
  getLeaderboard,
  getLeaderboardPosition,
  getRepoFilterOptions,
  getRepoWithIssues,
  getUserTotals,
  InvalidCursorError,
  listIssues,
  listLeaderboardLanguages,
  listRepos,
  QueryInputError,
  refreshLeaderboards,
} from "./queries";
import { pointEvents, users } from "./schema";
import { openTestDatabase, resetTestData } from "./test-support/database";
import { createIssue, createRepo, createUser } from "./test-support/fixtures";

let handle: DatabaseHandle;

beforeAll(() => {
  handle = openTestDatabase();
});

beforeEach(async () => {
  await resetTestData(handle);
});

afterAll(async () => {
  await handle.close();
});

function uuidDescCompare(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

describe("listRepos", () => {
  it("returns listed repos ordered by trending_score desc then id desc, excluding other statuses", async () => {
    const top = await createRepo(handle, { trendingScore: "9.5" });
    const tiedA = await createRepo(handle, { trendingScore: "5" });
    const tiedB = await createRepo(handle, { trendingScore: "5" });
    await createRepo(handle, { trendingScore: "99", status: "hidden", listedAt: null });
    await createRepo(handle, { trendingScore: "50", status: "removed", listedAt: null });

    const page = await listRepos(handle.db);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((item) => item.id)).toEqual([
      top.id,
      ...[tiedA.id, tiedB.id].sort(uuidDescCompare),
    ]);
    expect(page.items[0]?.trendingScore).toBe("9.5000");
    expect(typeof page.items[0]?.githubId).toBe("string");
  });

  it("filters by language, topic and full-text search", async () => {
    const match = await createRepo(handle, {
      primaryLanguage: "TypeScript",
      topics: ["cli", "ai"],
      description: "A fast terminal workspace",
      summary: "Terminal tooling",
    });
    await createRepo(handle, {
      primaryLanguage: "Rust",
      topics: ["cli"],
      description: "A key value store",
    });

    expect((await listRepos(handle.db, { language: "TypeScript" })).items.map((i) => i.id)).toEqual(
      [match.id],
    );
    expect((await listRepos(handle.db, { topic: "ai" })).items.map((i) => i.id)).toEqual([
      match.id,
    ]);
    expect((await listRepos(handle.db, { search: "terminal" })).items.map((i) => i.id)).toEqual([
      match.id,
    ]);
    expect((await listRepos(handle.db, { search: "nonexistentterm" })).items).toEqual([]);
  });

  it("paginates stably with tied scores while new rows arrive", async () => {
    const created = [];
    for (let index = 0; index < 5; index += 1) {
      created.push(await createRepo(handle, { trendingScore: "5" }));
    }
    const expectedOrder = created.map((repo) => repo.id).sort(uuidDescCompare);

    const seen: string[] = [];
    const first = await listRepos(handle.db, { limit: 2 });
    seen.push(...first.items.map((item) => item.id));
    expect(first.nextCursor).not.toBeNull();

    // A new hot repo appears mid-pagination; it must not disturb the remaining pages.
    await createRepo(handle, { trendingScore: "100" });

    let cursor = first.nextCursor;
    while (cursor !== null) {
      const page = await listRepos(handle.db, { limit: 2, cursor });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    }

    expect(seen).toEqual(expectedOrder);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("filters by license, min stars, beginner issues and recency; sorts by stars and newest", async () => {
    const match = await createRepo(handle, {
      licenseSpdx: "MIT",
      stars: 500,
      pushedAt: new Date(),
      listedAt: new Date("2026-12-01T00:00:00Z"),
    });
    await createIssue(handle, match.id, { labels: ["Good First Issue"] });
    const other = await createRepo(handle, {
      licenseSpdx: "Apache-2.0",
      stars: 5,
      pushedAt: new Date("2020-01-01T00:00:00Z"),
      listedAt: new Date("2026-01-01T00:00:00Z"),
    });
    await createIssue(handle, other.id, { labels: ["bug"] });

    expect((await listRepos(handle.db, { license: "MIT" })).items.map((i) => i.id)).toEqual([
      match.id,
    ]);
    expect((await listRepos(handle.db, { minStars: 100 })).items.map((i) => i.id)).toEqual([
      match.id,
    ]);
    const beginner = await listRepos(handle.db, { hasBeginnerIssues: true });
    expect(beginner.items.map((i) => i.id)).toEqual([match.id]);
    expect(beginner.items[0]?.beginnerIssueCount).toBe(1);
    expect((await listRepos(handle.db, { pushedWithinDays: 30 })).items.map((i) => i.id)).toEqual([
      match.id,
    ]);

    const byStars = await listRepos(handle.db, { sort: "stars", limit: 1 });
    expect(byStars.items.map((i) => i.id)).toEqual([match.id]);
    const byStars2 = await listRepos(handle.db, {
      sort: "stars",
      limit: 1,
      cursor: byStars.nextCursor ?? undefined,
    });
    expect(byStars2.items.map((i) => i.id)).toEqual([other.id]);

    const byNewest = await listRepos(handle.db, { sort: "newest" });
    expect(byNewest.items.map((i) => i.id)).toEqual([match.id, other.id]);

    const facets = await getRepoFilterOptions(handle.db);
    expect(facets.licenses).toEqual(expect.arrayContaining(["MIT", "Apache-2.0"]));
  });

  it("rejects an invalid cursor without echoing it", async () => {
    const error = await listRepos(handle.db, { cursor: "not-a-valid-cursor" }).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidCursorError);
    expect(String((error as Error).message)).not.toContain("not-a-valid-cursor");
  });
});

describe("listIssues and getRepoWithIssues", () => {
  it("never leaks issues from unlisted or unapproved repos, whatever the filter", async () => {
    const listed = await createRepo(handle);
    const hiddenApproved = await createRepo(handle, {
      status: "hidden",
      listedAt: null,
      reviewState: "approved",
      approvedAt: new Date(),
    });
    const pending = await createRepo(handle, {
      status: "hidden",
      listedAt: null,
      reviewState: "pending",
      approvedAt: null,
      approvedBy: null,
    });
    const dismissed = await createRepo(handle, {
      status: "hidden",
      listedAt: null,
      reviewState: "dismissed",
      approvedAt: null,
      approvedBy: null,
      reviewReason: "Not a fit.",
    });
    const removed = await createRepo(handle, { status: "removed", listedAt: null });
    const openLow = await createIssue(handle, listed.id, {
      state: "open",
      rating: 600,
      ratingSource: "label",
      ratingReasons: ["Easy label matched."],
      points: 60,
      labels: ["good first issue", "docs"],
    });
    const closedHigh = await createIssue(handle, listed.id, {
      state: "closed",
      rating: 2000,
      ratingSource: "manual",
      ratingReasons: ["Manual high rating."],
      points: 200,
      labels: ["bug"],
    });
    const leaked = await Promise.all([
      createIssue(handle, hiddenApproved.id, { state: "open" }),
      createIssue(handle, pending.id, { state: "open" }),
      createIssue(handle, dismissed.id, { state: "open" }),
      createIssue(handle, removed.id, { state: "open" }),
    ]);

    const all = await listIssues(handle.db);
    expect(all.items.map((item) => item.id).sort()).toEqual([openLow.id, closedHigh.id].sort());

    expect((await listIssues(handle.db, { state: "open" })).items.map((i) => i.id)).toEqual([
      openLow.id,
    ]);
    expect((await listIssues(handle.db, { minRating: 701 })).items.map((i) => i.id)).toEqual([
      closedHigh.id,
    ]);
    const low = await listIssues(handle.db, { maxRating: 700 });
    expect(low.items.map((i) => i.id)).toEqual([openLow.id]);
    expect(low.items[0]).toMatchObject({
      rating: 600,
      ratingSource: "label",
      ratingReasons: ["Easy label matched."],
      points: 60,
    });
    expect(low.items[0]).not.toHaveProperty("difficulty");
    expect((await listIssues(handle.db, { label: "docs" })).items.map((i) => i.id)).toEqual([
      openLow.id,
    ]);

    // No filter, repo filter, or direct repo-page lookup can bypass visibility.
    for (const repoId of [hiddenApproved.id, pending.id, dismissed.id, removed.id]) {
      expect((await listIssues(handle.db, { repoId })).items).toEqual([]);
    }
    expect(
      await getRepoWithIssues(handle.db, {
        owner: pending.owner,
        name: pending.name,
      }),
    ).toBeNull();
    expect(
      (await listIssues(handle.db, { limit: 50 })).items.some((item) =>
        leaked.map((issue) => issue.id).includes(item.id),
      ),
    ).toBe(false);
    // A legacy bypass flag is ignored and never widens visibility.
    const bypassed = await listIssues(handle.db, {
      includeUnlisted: true,
    } as unknown as Parameters<typeof listIssues>[1]);
    expect(bypassed.items.map((item) => item.id).sort()).toEqual(
      [openLow.id, closedHigh.id].sort(),
    );
  });

  it("gates public issues by rating_state and the strict 24h provisional grace", async () => {
    const repo = await createRepo(handle);
    const old = new Date(Date.now() - 25 * 3600_000);
    const recent = new Date(Date.now() - 23 * 3600_000);

    const rated = await createIssue(handle, repo.id, { ratingState: "rated" });
    const manualOpen = await createIssue(handle, repo.id, {
      ratingState: "manual_review",
      createdAt: old,
    });
    const pendingRecent = await createIssue(handle, repo.id, {
      ratingState: "pending",
      createdAt: recent,
    });
    const pendingOld = await createIssue(handle, repo.id, {
      ratingState: "pending",
      createdAt: old,
    });
    const failedRecent = await createIssue(handle, repo.id, {
      ratingState: "rating_failed",
      createdAt: recent,
    });
    const failedOld = await createIssue(handle, repo.id, {
      ratingState: "rating_failed",
      createdAt: old,
    });

    const items = await listIssues(handle.db, { repoId: repo.id, limit: 50 });
    const ids = items.items.map((item) => item.id).sort();
    expect(ids).toEqual([rated.id, pendingOld.id, failedOld.id].sort());
    for (const excluded of [manualOpen.id, pendingRecent.id, failedRecent.id]) {
      expect(ids).not.toContain(excluded);
    }
    // Repo page uses the same gate.
    const page = await getRepoWithIssues(handle.db, { owner: repo.owner, name: repo.name });
    expect(page?.issues.items.map((item) => item.id).sort()).toEqual(ids);
  });

  it("paginates stably with tied github_updated_at timestamps", async () => {
    const repo = await createRepo(handle);
    const sameTime = new Date("2026-03-01T12:00:00.000Z");
    const created = [];
    for (let index = 0; index < 4; index += 1) {
      created.push(await createIssue(handle, repo.id, { githubUpdatedAt: sameTime }));
    }
    const expected = created.map((issue) => issue.id).sort(uuidDescCompare);

    const seen: string[] = [];
    const first = await listIssues(handle.db, { repoId: repo.id, limit: 2 });
    seen.push(...first.items.map((item) => item.id));

    await createIssue(handle, repo.id, {
      githubUpdatedAt: new Date("2026-04-01T00:00:00.000Z"),
    });

    let cursor = first.nextCursor;
    while (cursor !== null) {
      const page = await listIssues(handle.db, { repoId: repo.id, limit: 2, cursor });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(expected);
  });

  it("filters issues by language, rating, and legacy points and sorts by newest, discussed and rating", async () => {
    const repo = await createRepo(handle, { primaryLanguage: "Rust" });
    const quiet = await createIssue(handle, repo.id, {
      rating: 500,
      ratingSource: "manual",
      ratingReasons: ["Lowest manual rating."],
      points: 50,
      commentsCount: 0,
      githubCreatedAt: new Date("2026-01-01T00:00:00Z"),
      githubUpdatedAt: new Date("2026-06-01T00:00:00Z"),
    });
    const loud = await createIssue(handle, repo.id, {
      rating: 1200,
      ratingSource: "heuristic",
      ratingReasons: ["Heuristic anchor."],
      points: 120,
      commentsCount: 42,
      githubCreatedAt: new Date("2026-05-01T00:00:00Z"),
      githubUpdatedAt: new Date("2026-01-01T00:00:00Z"),
    });

    expect((await listIssues(handle.db, { language: "Rust" })).items).toHaveLength(2);
    expect((await listIssues(handle.db, { language: "Go" })).items).toHaveLength(0);
    expect((await listIssues(handle.db, { minRating: 600 })).items.map((i) => i.id)).toEqual([
      loud.id,
    ]);
    expect((await listIssues(handle.db, { maxRating: 500 })).items.map((i) => i.id)).toEqual([
      quiet.id,
    ]);
    expect((await listIssues(handle.db, { minRating: 500, maxRating: 2500 })).items).toHaveLength(
      2,
    );
    // Non-step bounds are accepted by the query layer (web bands use 701, 1001, ...).
    expect((await listIssues(handle.db, { minRating: 701, maxRating: 1000 })).items).toEqual([]);
    expect((await listIssues(handle.db, { minRating: 900 })).items.map((i) => i.id)).toEqual([
      loud.id,
    ]);
    // Legacy points-range filters remain supported for compatibility.
    expect((await listIssues(handle.db, { minPoints: 100 })).items.map((i) => i.id)).toEqual([
      loud.id,
    ]);
    expect((await listIssues(handle.db, { maxPoints: 60 })).items.map((i) => i.id)).toEqual([
      quiet.id,
    ]);
    for (const badInput of [
      { minRating: 450 },
      { maxRating: 2510 },
      { minRating: 100 },
      { minRating: 1200, maxRating: 600 },
    ]) {
      await expect(listIssues(handle.db, badInput)).rejects.toThrow();
    }
    expect((await listIssues(handle.db, { sort: "newest" })).items.map((i) => i.id)).toEqual([
      loud.id,
      quiet.id,
    ]);
    const discussedFirst = await listIssues(handle.db, { sort: "discussed", limit: 1 });
    expect(discussedFirst.items.map((i) => i.id)).toEqual([loud.id]);
    const discussedSecond = await listIssues(handle.db, {
      sort: "discussed",
      limit: 1,
      cursor: discussedFirst.nextCursor ?? undefined,
    });
    expect(discussedSecond.items.map((i) => i.id)).toEqual([quiet.id]);

    const ratingFirst = await listIssues(handle.db, { sort: "rating", limit: 1 });
    expect(ratingFirst.items.map((i) => i.id)).toEqual([loud.id]);
    const ratingSecond = await listIssues(handle.db, {
      sort: "rating",
      limit: 1,
      cursor: ratingFirst.nextCursor ?? undefined,
    });
    expect(ratingSecond.items.map((i) => i.id)).toEqual([quiet.id]);
  });

  it("paginates rating sort stably across tied ratings", async () => {
    const repo = await createRepo(handle);
    const tied = [];
    for (let index = 0; index < 4; index += 1) {
      tied.push(await createIssue(handle, repo.id, { rating: 1300, points: 130 }));
    }
    const top = await createIssue(handle, repo.id, { rating: 2000, points: 200 });
    const tiedExpected = tied.map((issue) => issue.id).sort(uuidDescCompare);

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listIssues(handle.db, {
        sort: "rating",
        repoId: repo.id,
        limit: 2,
        ...(cursor === undefined ? {} : { cursor }),
      });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual([top.id, ...tiedExpected]);
  });

  it("loads a repo with its issues case-insensitively and returns null when missing", async () => {
    const repo = await createRepo(handle, { owner: "Acme", name: "Widget" });
    const low = await createIssue(handle, repo.id, { rating: 600, points: 60 });
    const high = await createIssue(handle, repo.id, { rating: 1800, points: 180 });

    const found = await getRepoWithIssues(handle.db, { owner: "acme", name: "widget" });
    expect(found?.repo.id).toBe(repo.id);
    expect(found?.issues.items.map((i) => i.id).sort()).toEqual([low.id, high.id].sort());
    expect(found?.repo.beginnerIssueCount).toBe(0);
    expect(found?.repo.maintainers).toEqual([]);

    const filtered = await getRepoWithIssues(handle.db, {
      owner: "acme",
      name: "widget",
      minRating: 701,
      maxRating: 2000,
      sort: "rating",
    });
    expect(filtered?.issues.items.map((i) => i.id)).toEqual([high.id]);

    expect(await getRepoWithIssues(handle.db, { owner: "nobody", name: "nothing" })).toBeNull();
  });
});

describe("leaderboard and totals", () => {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const thisMonth = new Date(monthStart.getTime() + 60 * 60 * 1000);
  const lastMonth = new Date(monthStart.getTime() - 24 * 60 * 60 * 1000);

  async function addEvent(
    userId: string,
    prNodeId: string,
    points: number,
    createdAt: Date,
    reason: "merged_pr" | "revert" | "bonus" | "adjustment" = "merged_pr",
  ): Promise<void> {
    await handle.db.insert(pointEvents).values({
      userId,
      prNodeId,
      prUrl: `https://example.invalid/pr/${prNodeId}`,
      points,
      reason,
      createdAt,
    });
  }

  it("aggregates all-time points, excludes banned users and ranks with a stable keyset", async () => {
    const alice = await createUser(handle, { login: "alice" });
    const bob = await createUser(handle, { login: "bob" });
    const banned = await createUser(handle, { login: "banned", bannedAt: new Date() });
    await addEvent(alice.id, "PR_a1", 100, thisMonth);
    await addEvent(alice.id, "PR_a2", 50, lastMonth);
    await addEvent(alice.id, "PR_a3", -20, thisMonth, "revert");
    await addEvent(bob.id, "PR_b1", 100, thisMonth);
    await addEvent(banned.id, "PR_c1", 500, thisMonth);
    await refreshLeaderboards(handle.db);

    const allTime = await getLeaderboard(handle.db);
    expect(allTime.items.map((item) => [item.login, item.totalPoints, item.eventCount])).toEqual([
      ["alice", "130", "3"],
      ["bob", "100", "1"],
    ]);

    const page1 = await getLeaderboard(handle.db, { limit: 1 });
    expect(page1.items.map((i) => i.login)).toEqual(["alice"]);
    const page2 = await getLeaderboard(handle.db, {
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items.map((i) => i.login)).toEqual(["bob"]);
    expect(page2.nextCursor).toBeNull();
  });

  it("supports the monthly leaderboard for the current and an explicit month", async () => {
    const alice = await createUser(handle, { login: "alice" });
    const bob = await createUser(handle, { login: "bob" });
    await addEvent(alice.id, "PR_a1", 100, thisMonth);
    await addEvent(alice.id, "PR_a2", 50, lastMonth);
    await addEvent(bob.id, "PR_b1", 77, new Date("2026-01-15T00:00:00.000Z"));
    await refreshLeaderboards(handle.db);

    const current = await getLeaderboard(handle.db, { period: "monthly" });
    expect(current.items.map((item) => [item.login, item.totalPoints])).toEqual([["alice", "100"]]);

    const january = await getLeaderboard(handle.db, { period: "monthly", month: "2026-01" });
    expect(january.items.map((item) => [item.login, item.totalPoints])).toEqual([["bob", "77"]]);

    await expect(
      getLeaderboard(handle.db, { period: "all_time", month: "2026-01" }),
    ).rejects.toBeInstanceOf(QueryInputError);
  });

  it("breaks ties by earliest reached_at then lower(login) and paginates stably", async () => {
    const carol = await createUser(handle, { login: "carol" });
    const alice = await createUser(handle, { login: "alice" });
    const bob = await createUser(handle, { login: "bob" });
    const earliest = new Date("2026-02-01T10:00:00.000Z");
    const later = new Date("2026-02-02T10:00:00.000Z");
    await addEvent(carol.id, "PR_c1", 50, earliest);
    await addEvent(alice.id, "PR_a1", 50, later);
    await addEvent(bob.id, "PR_b1", 50, later);
    await refreshLeaderboards(handle.db);

    const expected = [carol.id, alice.id, bob.id];
    const seen: string[] = [];
    const ranks: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await getLeaderboard(handle.db, {
        limit: 1,
        ...(cursor === null ? {} : { cursor }),
      });
      seen.push(...page.items.map((item) => item.userId));
      ranks.push(...page.items.map((item) => item.rank));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual(expected);
    expect(ranks).toEqual(["1", "2", "3"]);
  });

  it("supports jump-to-me with startAtUserId, absolute ranks and flagged-user exclusion", async () => {
    const alice = await createUser(handle, { login: "alice" });
    const bob = await createUser(handle, { login: "bob" });
    const carol = await createUser(handle, { login: "carol" });
    const flagged = await createUser(handle, { login: "dave" });
    await addEvent(alice.id, "PR_a1", 100, thisMonth);
    await addEvent(bob.id, "PR_b1", 80, thisMonth);
    await addEvent(carol.id, "PR_c1", 60, thisMonth);
    await addEvent(flagged.id, "PR_d1", 40, thisMonth);
    await handle.db
      .update(users)
      .set({ abuseFlaggedAt: new Date(), abuseFlagReason: "test_flag" })
      .where(eq(users.id, flagged.id));
    await refreshLeaderboards(handle.db);

    const firstPage = await getLeaderboard(handle.db, { limit: 1, startAtUserId: bob.id });
    expect(firstPage.items.map((item) => [item.login, item.rank, item.totalPoints])).toEqual([
      ["bob", "2", "80"],
    ]);
    const rest = await getLeaderboard(handle.db, {
      limit: 2,
      cursor: firstPage.nextCursor ?? undefined,
    });
    expect(rest.items.map((item) => [item.login, item.rank])).toEqual([["carol", "3"]]);
    expect(rest.nextCursor).toBeNull();

    const position = await getLeaderboardPosition(handle.db, { userId: carol.id });
    expect(position).toMatchObject({ login: "carol", rank: "3", totalPoints: "60" });
    expect(await getLeaderboardPosition(handle.db, { userId: flagged.id })).toBeNull();
    const flaggedJump = await getLeaderboard(handle.db, { startAtUserId: flagged.id });
    expect(flaggedJump.items).toEqual([]);

    await expect(
      getLeaderboard(handle.db, { cursor: "abc", startAtUserId: bob.id }),
    ).rejects.toBeInstanceOf(QueryInputError);
  });

  it("serves the per-language leaderboard and validates language options", async () => {
    const alice = await createUser(handle, { login: "alice" });
    const bob = await createUser(handle, { login: "bob" });
    const addWithLanguage = async (
      userId: string,
      prNodeId: string,
      points: number,
      repoLanguage: string,
    ): Promise<void> => {
      await handle.db.insert(pointEvents).values({
        userId,
        prNodeId,
        prUrl: `https://example.invalid/pr/${prNodeId}`,
        points,
        reason: "merged_pr",
        meta: { repoLanguage },
        createdAt: thisMonth,
      });
    };
    await addWithLanguage(alice.id, "PR_ts1", 100, "TypeScript");
    await addWithLanguage(bob.id, "PR_ts2", 50, "TypeScript");
    await addWithLanguage(alice.id, "PR_rs1", 30, "Rust");
    await refreshLeaderboards(handle.db);

    expect(await listLeaderboardLanguages(handle.db)).toEqual([
      { language: "Rust", userCount: "1" },
      { language: "TypeScript", userCount: "2" },
    ]);
    const ts = await getLeaderboard(handle.db, { period: "language", language: "TypeScript" });
    expect(ts.items.map((item) => [item.login, item.totalPoints, item.rank])).toEqual([
      ["alice", "100", "1"],
      ["bob", "50", "2"],
    ]);
    const rust = await getLeaderboard(handle.db, { period: "language", language: "Rust" });
    expect(rust.items.map((item) => [item.login, item.totalPoints, item.rank])).toEqual([
      ["alice", "30", "1"],
    ]);
    const position = await getLeaderboardPosition(handle.db, {
      period: "language",
      language: "TypeScript",
      userId: bob.id,
    });
    expect(position).toMatchObject({ rank: "2", totalPoints: "50" });

    await expect(getLeaderboard(handle.db, { period: "language" })).rejects.toBeInstanceOf(
      QueryInputError,
    );
    await expect(
      getLeaderboard(handle.db, { period: "all_time", language: "Rust" }),
    ).rejects.toBeInstanceOf(QueryInputError);
  });

  it("matches the deterministic leaderboard snapshot", async () => {
    const carol = await createUser(handle, { login: "carol" });
    const dave = await createUser(handle, { login: "dave" });
    const bob = await createUser(handle, { login: "bob" });
    const alice = await createUser(handle, { login: "alice" });
    await addEvent(alice.id, "PR_a1", 100, new Date("2026-01-01T10:00:00.000Z"));
    await addEvent(alice.id, "PR_a2", -20, new Date("2026-03-01T10:00:00.000Z"));
    await addEvent(bob.id, "PR_b1", 50, new Date("2026-01-01T09:00:00.000Z"));
    await addEvent(bob.id, "PR_b2", 50, new Date("2026-02-01T09:00:00.000Z"));
    await addEvent(carol.id, "PR_c1", 100, new Date("2026-01-15T09:00:00.000Z"));
    await addEvent(dave.id, "PR_d1", 100, new Date("2026-01-15T09:00:00.000Z"));
    await refreshLeaderboards(handle.db);

    const snapshotProjection = async (period: "all_time" | "monthly", month?: string) => {
      const result = [];
      let cursor: string | null = null;
      do {
        const page = await getLeaderboard(handle.db, {
          period,
          ...(month === undefined ? {} : { month }),
          limit: 2,
          ...(cursor === null ? {} : { cursor }),
        });
        result.push(
          ...page.items.map((item) => ({
            rank: item.rank,
            login: item.login,
            totalPoints: item.totalPoints,
            eventCount: item.eventCount,
            reachedAt: item.reachedAt,
          })),
        );
        cursor = page.nextCursor;
      } while (cursor !== null);
      return result;
    };

    await expect(snapshotProjection("all_time")).resolves.toMatchSnapshot("all-time leaderboard");
    await expect(snapshotProjection("monthly", "2026-01")).resolves.toMatchSnapshot(
      "January 2026 leaderboard",
    );
  });

  it("computes exact all-time and current-month totals from the ledger", async () => {
    const user = await createUser(handle);
    await addEvent(user.id, "PR_1", 30, thisMonth);
    await addEvent(user.id, "PR_2", 20, thisMonth, "bonus");
    await addEvent(user.id, "PR_3", 100, lastMonth);
    await addEvent(user.id, "PR_4", -40, lastMonth, "revert");

    const totals = await getUserTotals(handle.db, { userId: user.id });
    expect(totals).toEqual({
      userId: user.id,
      allTimePoints: "110",
      monthPoints: "50",
      eventCount: "4",
    });

    const empty = await getUserTotals(handle.db, { userId: crypto.randomUUID() });
    expect(empty).toMatchObject({ allTimePoints: "0", monthPoints: "0", eventCount: "0" });
  });
});
