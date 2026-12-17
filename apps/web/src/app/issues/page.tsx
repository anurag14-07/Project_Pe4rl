import { MIN_REPO_AGE_DAYS, MIN_REPO_STARS } from "@osquest/core";
import type { Metadata } from "next";
import Link from "next/link";
import { FilterForm } from "@/components/FilterForm";
import { IssueRow } from "@/components/IssueRow";
import { Pagination } from "@/components/Pagination";
import { getFacets, getIssuesExplorer } from "@/lib/data";
import { ISSUES_PAGE_SIZE, parseIssuesExplorerParams, type SearchParamsInput } from "@/lib/filters";
import { repoAgeDays } from "@/lib/format";
import { canonicalUrl, pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Issues"),
  description:
    "Browse open issues across hand-curated repositories. Filter by difficulty, language, label and points.",
  alternates: { canonical: canonicalUrl("/issues") },
};

// Queries (2): listIssues(filters, limit 30) + facet languages.
export default async function IssuesPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const params = parseIssuesExplorerParams(await searchParams);
  const [page, facets] = await Promise.all([
    getIssuesExplorer({
      state: "open",
      limit: ISSUES_PAGE_SIZE,
      ...(params.difficulty !== undefined ? { difficulty: params.difficulty } : {}),
      ...(params.language !== undefined ? { language: params.language } : {}),
      ...(params.label !== undefined ? { label: params.label } : {}),
      ...(params.minPoints !== undefined ? { minPoints: params.minPoints } : {}),
      ...(params.maxPoints !== undefined ? { maxPoints: params.maxPoints } : {}),
      ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
    }),
    getFacets(),
  ]);

  return (
    <div className="shell">
      <h1>Issue explorer</h1>
      <p className="lede">
        Not sure which project fits? Start from the issue: filter by difficulty, language, label, or
        the points a merged fix would earn.
      </p>

      <FilterForm action="/issues">
        <label className="filter-field">
          Difficulty
          <select name="difficulty" defaultValue={params.difficulty ?? ""}>
            <option value="">Any difficulty</option>
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>
        </label>
        <label className="filter-field">
          Language
          <select name="language" defaultValue={params.language ?? ""}>
            <option value="">Any language</option>
            {facets.languages.map((language) => (
              <option key={language} value={language}>
                {language}
              </option>
            ))}
          </select>
        </label>
        <label className="filter-field">
          Label
          <input
            type="search"
            name="label"
            defaultValue={params.label ?? ""}
            placeholder="e.g. good first issue"
          />
        </label>
        <label className="filter-field">
          Min points
          <input
            type="number"
            name="minPoints"
            min={0}
            defaultValue={params.minPoints ?? ""}
            inputMode="numeric"
          />
        </label>
        <label className="filter-field">
          Max points
          <input
            type="number"
            name="maxPoints"
            min={0}
            defaultValue={params.maxPoints ?? ""}
            inputMode="numeric"
          />
        </label>
      </FilterForm>

      {page.items.length === 0 ? (
        <div className="empty-state">
          <h2>No issues match those filters</h2>
          <p>Try a wider points range or a different label.</p>
          <p>
            <Link href="/issues">Clear all filters</Link>
          </p>
        </div>
      ) : (
        <>
          <ul className="issue-list">
            {page.items.map((issue) => {
              const eligible =
                repoAgeDays(issue.repoGithubCreatedAt) >= MIN_REPO_AGE_DAYS &&
                issue.repoStars >= MIN_REPO_STARS;
              return (
                <li key={issue.id}>
                  <IssueRow issue={issue} showRepo pointsEligible={eligible} />
                </li>
              );
            })}
          </ul>
          <Pagination
            path="/issues"
            params={{
              difficulty: params.difficulty,
              language: params.language,
              label: params.label,
              minPoints: params.minPoints,
              maxPoints: params.maxPoints,
            }}
            nextCursor={page.nextCursor}
          />
        </>
      )}
    </div>
  );
}
