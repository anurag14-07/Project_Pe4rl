/**
 * Pure filtering for the home-page repository explorer preview.
 *
 * The canonical, linkable, cacheable views live on `/repos` and `/issues` with
 * their filters in `searchParams`. The home explorer filters a small
 * server-rendered slice in the browser for instant feedback and links out to
 * the catalog with the same parameters for the full, shareable result set.
 */

export interface ExplorerRepo {
  readonly fullName: string;
  readonly owner: string;
  readonly name: string;
  readonly description: string | null;
  readonly summary: string | null;
  readonly primaryLanguage: string | null;
  readonly topics: readonly string[];
  readonly stars: number;
  readonly beginnerIssueCount: number;
  readonly pushedAt: string | null;
}

export type ExplorerSort = "stars" | "beginner" | "recent";

export interface ExplorerFilters {
  readonly query: string;
  /** Language name, or "All" for no language filter. */
  readonly language: string;
  readonly beginnerOnly: boolean;
  readonly sort: ExplorerSort;
}

const ALL_LANGUAGES = "All";
const MAX_LANGUAGE_PILLS = 6;

function searchableText(repo: ExplorerRepo): string {
  return [
    repo.fullName,
    repo.description ?? "",
    repo.summary ?? "",
    repo.primaryLanguage ?? "",
    ...repo.topics,
  ]
    .join(" ")
    .toLowerCase();
}

function compareStars(a: ExplorerRepo, b: ExplorerRepo): number {
  return b.stars - a.stars;
}

function compareRecent(a: ExplorerRepo, b: ExplorerRepo): number {
  const left = a.pushedAt ?? "";
  const right = b.pushedAt ?? "";
  if (left === right) return compareStars(a, b);
  if (left === "") return 1;
  if (right === "") return -1;
  return right.localeCompare(left);
}

/** Filters and sorts repositories without mutating the input. */
export function filterAndSortRepos<T extends ExplorerRepo>(
  repos: readonly T[],
  filters: ExplorerFilters,
): T[] {
  const query = filters.query.trim().toLowerCase();
  const language = filters.language.trim();

  const filtered = repos.filter((repo) => {
    if (language !== "" && language !== ALL_LANGUAGES) {
      if ((repo.primaryLanguage ?? "") !== language) return false;
    }
    if (filters.beginnerOnly && repo.beginnerIssueCount <= 0) return false;
    if (query.length > 0 && !searchableText(repo).includes(query)) return false;
    return true;
  });

  const sorted = [...filtered];
  if (filters.sort === "beginner") {
    sorted.sort((a, b) => b.beginnerIssueCount - a.beginnerIssueCount || compareStars(a, b));
  } else if (filters.sort === "recent") {
    sorted.sort(compareRecent);
  } else {
    sorted.sort(compareStars);
  }
  return sorted;
}

/** Language names present in the slice, most common first (then alphabetical). */
export function languageOptions(repos: readonly ExplorerRepo[]): string[] {
  const counts = new Map<string, number>();
  for (const repo of repos) {
    const language = repo.primaryLanguage;
    if (language === null || language.trim() === "") continue;
    counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([leftName, leftCount], [rightName, rightCount]) => {
      if (leftCount !== rightCount) return rightCount - leftCount;
      return leftName.localeCompare(rightName);
    })
    .slice(0, MAX_LANGUAGE_PILLS)
    .map(([language]) => language);
}

/** Repo detail path for a full name; falls back to the catalog when malformed. */
export function repoDetailHref(fullName: string): string {
  const parts = fullName.split("/");
  const [first, second] = parts;
  if (
    parts.length !== 2 ||
    first === undefined ||
    second === undefined ||
    first === "" ||
    second === ""
  ) {
    return "/repos";
  }
  return `/repos/${encodeURIComponent(first)}/${encodeURIComponent(second)}`;
}

/** Catalog URL that reproduces the current preview filters as a linkable view. */
export function catalogHref(filters: ExplorerFilters): string {
  const params = new URLSearchParams();
  const query = filters.query.trim();
  if (query.length > 0) params.set("q", query);
  if (filters.language !== "" && filters.language !== ALL_LANGUAGES) {
    params.set("language", filters.language);
  }
  if (filters.beginnerOnly) params.set("beginner", "1");
  if (filters.sort === "stars") params.set("sort", "stars");
  if (filters.sort === "recent") params.set("sort", "newest");
  const queryString = params.toString();
  return queryString.length > 0 ? `/repos?${queryString}` : "/repos";
}
