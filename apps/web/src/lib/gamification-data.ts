import {
  getLeaderboard,
  type LeaderboardEntry,
  type LeaderboardLanguageOption,
  listLeaderboardLanguages,
  type Page,
} from "@osquest/db";
import { unstable_cache } from "next/cache";
import { getDb } from "./db";
import {
  LEADERBOARD_PAGE_SIZE,
  type LeaderboardParams,
  type LeaderboardPeriod,
} from "./gamification";

/**
 * Cached reads over the leaderboard materialized views. Pages never compute
 * ranks in memory; the SQL views are refreshed by the worker and the Next
 * data cache adds a short revalidation window so the public board stays fast
 * and cacheable while remaining free of request auth.
 */

const fetchLeaderboardLanguages = unstable_cache(
  async (): Promise<LeaderboardLanguageOption[]> => {
    return listLeaderboardLanguages(getDb());
  },
  ["leaderboard-languages"],
  { tags: ["leaderboard"], revalidate: 60 },
);

export async function getCachedLeaderboardLanguages(): Promise<LeaderboardLanguageOption[]> {
  return fetchLeaderboardLanguages();
}

const fetchLeaderboardPage = unstable_cache(
  async (
    period: LeaderboardPeriod,
    month: string | null,
    language: string | null,
    cursor: string | null,
  ): Promise<Page<LeaderboardEntry>> => {
    return getLeaderboard(getDb(), {
      period,
      limit: LEADERBOARD_PAGE_SIZE,
      ...(month !== null ? { month } : {}),
      ...(language !== null ? { language } : {}),
      ...(cursor !== null ? { cursor } : {}),
    });
  },
  ["leaderboard-page"],
  { tags: ["leaderboard"], revalidate: 60 },
);

export async function getCachedLeaderboardPage(
  params: LeaderboardParams,
): Promise<Page<LeaderboardEntry>> {
  return fetchLeaderboardPage(
    params.period,
    params.period === "monthly" ? (params.month ?? null) : null,
    params.period === "language" ? (params.language ?? null) : null,
    params.cursor ?? null,
  );
}
