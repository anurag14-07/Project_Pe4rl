import { MIN_REPO_AGE_DAYS, MIN_REPO_STARS } from "@osquest/core";
import {
  getRepoFilterOptions,
  getRepoWithIssues,
  type IssueListItem,
  listIssues,
  listRepos,
  type RepoFilterOptions,
  type RepoListItem,
} from "@osquest/db";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import { getDb } from "./db";
import { ISSUES_PAGE_SIZE, type RepoIssuesParams, ratingRangeBounds } from "./filters";
import { repoAgeDays } from "./format";

/**
 * Serializable DTOs (dates as ISO strings) so tag-cached values survive the
 * Next data cache. Query budget per page (miss): home 1, repo 2, catalog 2, issues 1.
 */
export interface RepoCardData
  extends Omit<RepoListItem, "pushedAt" | "githubCreatedAt" | "listedAt" | "lastSyncedAt"> {
  readonly pushedAt: string | null;
  readonly githubCreatedAt: string | null;
  readonly listedAt: string | null;
  readonly lastSyncedAt: string | null;
}

export interface IssueData
  extends Omit<IssueListItem, "githubCreatedAt" | "githubUpdatedAt" | "lastSyncedAt"> {
  readonly githubCreatedAt: string;
  readonly githubUpdatedAt: string;
  readonly lastSyncedAt: string | null;
}

export interface RepoDetailData {
  readonly id: string;
  readonly githubId: string;
  readonly nodeId: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly description: string | null;
  readonly summary: string | null;
  readonly primaryLanguage: string | null;
  readonly topics: string[];
  readonly licenseSpdx: string | null;
  readonly stars: number;
  readonly forks: number;
  readonly openIssuesCount: number;
  readonly pushedAt: string | null;
  readonly githubCreatedAt: string | null;
  readonly defaultBranch: string;
  readonly isArchived: boolean;
  readonly isFork: boolean;
  readonly status: string;
  readonly listedAt: string | null;
  readonly lastSyncedAt: string | null;
  readonly trendingScore: string;
  readonly beginnerIssueCount: number;
  readonly maintainers: Array<{ login: string; source: string; rank: number }>;
  readonly issues: readonly IssueData[];
  readonly nextCursor: string | null;
  readonly pointsEligible: boolean;
}

function toRepoCard(item: RepoListItem): RepoCardData {
  return {
    ...item,
    pushedAt: item.pushedAt?.toISOString() ?? null,
    githubCreatedAt: item.githubCreatedAt?.toISOString() ?? null,
    listedAt: item.listedAt?.toISOString() ?? null,
    lastSyncedAt: item.lastSyncedAt?.toISOString() ?? null,
  };
}

function toIssue(item: IssueListItem): IssueData {
  return {
    ...item,
    githubCreatedAt: item.githubCreatedAt.toISOString(),
    githubUpdatedAt: item.githubUpdatedAt.toISOString(),
    lastSyncedAt: item.lastSyncedAt?.toISOString() ?? null,
  };
}

const fetchTrending = unstable_cache(
  async (limit: number) => {
    const page = await listRepos(getDb(), { limit });
    return page.items.map(toRepoCard);
  },
  ["home-trending"],
  { tags: ["home"], revalidate: 60 },
);

export const getTrendingRepos = cache(async (limit = 12): Promise<RepoCardData[]> => {
  return fetchTrending(limit);
});

export interface StageIssueData {
  readonly id: string;
  readonly repoFullName: string;
  readonly number: number;
  readonly title: string;
  readonly rating: number;
  readonly points: number;
}

const fetchHomeStageIssues = unstable_cache(
  async (limit: number) => {
    const page = await listIssues(getDb(), { state: "open", sort: "newest", limit });
    return page.items.map(
      (issue): StageIssueData => ({
        id: issue.id,
        repoFullName: issue.repoFullName,
        number: issue.number,
        title: issue.title,
        rating: issue.rating,
        points: issue.points,
      }),
    );
  },
  ["home-stage-issues"],
  { tags: ["home", "issues"], revalidate: 60 },
);

/** Real open issues for the home stage; never invented titles. */
export const getHomeStageIssues = cache(
  async (limit = 6): Promise<StageIssueData[]> => fetchHomeStageIssues(limit),
);

function repoPageCache(owner: string, name: string) {
  return unstable_cache(
    async (
      minRating: number | undefined,
      maxRating: number | undefined,
      label: string | undefined,
      sort: string,
      cursor: string | undefined,
    ) => {
      const result = await getRepoWithIssues(getDb(), {
        owner,
        name,
        state: "open",
        limit: ISSUES_PAGE_SIZE,
        sort: sort as "updated" | "newest" | "discussed" | "rating",
        ...(minRating !== undefined ? { minRating } : {}),
        ...(maxRating !== undefined ? { maxRating } : {}),
        ...(label !== undefined ? { label } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
      });
      if (result === null) return null;
      const { repo, issues } = result;
      const eligible =
        repoAgeDays(repo.githubCreatedAt) >= MIN_REPO_AGE_DAYS && repo.stars >= MIN_REPO_STARS;
      const detail: RepoDetailData = {
        id: repo.id,
        githubId: repo.githubId.toString(),
        nodeId: repo.nodeId,
        owner: repo.owner,
        name: repo.name,
        fullName: repo.fullName,
        description: repo.description,
        summary: repo.summary,
        primaryLanguage: repo.primaryLanguage,
        topics: repo.topics,
        licenseSpdx: repo.licenseSpdx,
        stars: repo.stars,
        forks: repo.forks,
        openIssuesCount: repo.openIssuesCount,
        pushedAt: repo.pushedAt?.toISOString() ?? null,
        githubCreatedAt: repo.githubCreatedAt?.toISOString() ?? null,
        defaultBranch: repo.defaultBranch,
        isArchived: repo.isArchived,
        isFork: repo.isFork,
        status: repo.status,
        listedAt: repo.listedAt?.toISOString() ?? null,
        lastSyncedAt: repo.lastSyncedAt?.toISOString() ?? null,
        trendingScore: repo.trendingScore,
        beginnerIssueCount: repo.beginnerIssueCount,
        maintainers: repo.maintainers,
        issues: issues.items.map(toIssue),
        nextCursor: issues.nextCursor,
        pointsEligible: eligible,
      };
      return detail;
    },
    ["repo-page", owner, name],
    {
      tags: ["home", "repo-page", `repo:${owner.toLowerCase()}/${name.toLowerCase()}`],
      revalidate: 300,
    },
  );
}

export const getRepoPage = cache(
  async (
    owner: string,
    name: string,
    filters: RepoIssuesParams,
  ): Promise<RepoDetailData | null> => {
    const bounds = ratingRangeBounds(filters.rating);
    return repoPageCache(owner, name)(
      bounds.minRating,
      bounds.maxRating,
      filters.label,
      filters.sort,
      filters.cursor,
    );
  },
);

export const getRepoSummaryForSeo = cache(async (owner: string, name: string) => {
  const detail = await getRepoPage(owner, name, { sort: "updated" });
  return detail;
});

export async function getCatalogPage(
  input: Parameters<typeof listRepos>[1],
): Promise<{ items: RepoCardData[]; nextCursor: string | null }> {
  const page = await listRepos(getDb(), input);
  return { items: page.items.map(toRepoCard), nextCursor: page.nextCursor };
}

const fetchFacets = unstable_cache(
  async (): Promise<RepoFilterOptions> => getRepoFilterOptions(getDb()),
  ["repo-filter-facets"],
  { tags: ["home"], revalidate: 120 },
);

export const getFacets = cache(async (): Promise<RepoFilterOptions> => fetchFacets());

export async function getIssuesExplorer(
  input: Parameters<typeof listIssues>[1],
): Promise<{ items: IssueData[]; nextCursor: string | null }> {
  const page = await listIssues(getDb(), input);
  return { items: page.items.map(toIssue), nextCursor: page.nextCursor };
}

/** All listed repos for the sitemap (keyset walk, capped). */
export async function getAllListedRepos(): Promise<RepoCardData[]> {
  const all: RepoCardData[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 200; page += 1) {
    const result = await listRepos(getDb(), {
      limit: 50,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    all.push(...result.items.map(toRepoCard));
    if (result.nextCursor === null) break;
    cursor = result.nextCursor;
  }
  return all;
}

export async function getAllOpenIssues(max = 5000): Promise<IssueData[]> {
  const all: IssueData[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 200; page += 1) {
    const result = await listIssues(getDb(), {
      state: "open",
      limit: 50,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    all.push(...result.items.map(toIssue));
    if (result.nextCursor === null || all.length >= max) break;
    cursor = result.nextCursor;
  }
  return all.slice(0, max);
}
