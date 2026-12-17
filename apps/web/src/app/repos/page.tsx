import type { Metadata } from "next";
import Link from "next/link";
import { FilterForm } from "@/components/FilterForm";
import { Pagination } from "@/components/Pagination";
import { RepoCard } from "@/components/RepoCard";
import { getCatalogPage, getFacets } from "@/lib/data";
import { parseRepoCatalogParams, REPOS_PAGE_SIZE, type SearchParamsInput } from "@/lib/filters";
import { canonicalUrl, pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Repos"),
  description: "Browse hand-curated open-source repositories with beginner-friendly issues.",
  alternates: { canonical: canonicalUrl("/repos") },
};

// Queries (2): listRepos(filters, limit 24) + getRepoFilterOptions facets.
export default async function ReposPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const params = parseRepoCatalogParams(await searchParams);
  const [page, facets] = await Promise.all([
    getCatalogPage({
      limit: REPOS_PAGE_SIZE,
      sort: params.sort,
      ...(params.q !== undefined ? { search: params.q } : {}),
      ...(params.language !== undefined ? { language: params.language } : {}),
      ...(params.topic !== undefined ? { topic: params.topic } : {}),
      ...(params.license !== undefined ? { license: params.license } : {}),
      ...(params.minStars !== undefined ? { minStars: params.minStars } : {}),
      ...(params.beginner ? { hasBeginnerIssues: true } : {}),
      ...(params.pushedWithinDays !== undefined
        ? { pushedWithinDays: params.pushedWithinDays }
        : {}),
      ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
    }),
    getFacets(),
  ]);

  const paginationParams = {
    q: params.q,
    language: params.language,
    topic: params.topic,
    license: params.license,
    minStars: params.minStars,
    beginner: params.beginner || undefined,
    pushedWithinDays: params.pushedWithinDays,
    sort: params.sort === "trending" ? undefined : params.sort,
  } as const;

  return (
    <div className="shell">
      <h1>Repository catalog</h1>
      <p className="lede">Every listed repository is reviewed by a human before it appears here.</p>

      <FilterForm action="/repos">
        <label className="filter-field">
          Search
          <input
            type="search"
            name="q"
            defaultValue={params.q ?? ""}
            placeholder="name, description…"
          />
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
          Topic
          <select name="topic" defaultValue={params.topic ?? ""}>
            <option value="">Any topic</option>
            {facets.topics.map((topic) => (
              <option key={topic} value={topic}>
                {topic}
              </option>
            ))}
          </select>
        </label>
        <label className="filter-field">
          License
          <select name="license" defaultValue={params.license ?? ""}>
            <option value="">Any license</option>
            {facets.licenses.map((license) => (
              <option key={license} value={license}>
                {license}
              </option>
            ))}
          </select>
        </label>
        <label className="filter-field">
          Minimum stars
          <input
            type="number"
            name="minStars"
            min={0}
            defaultValue={params.minStars ?? ""}
            inputMode="numeric"
          />
        </label>
        <label className="filter-field">
          Active within
          <select name="pushedWithinDays" defaultValue={params.pushedWithinDays ?? ""}>
            <option value="">Any time</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
            <option value="365">12 months</option>
          </select>
        </label>
        <label className="filter-field">
          Sort
          <select name="sort" defaultValue={params.sort}>
            <option value="trending">Trending</option>
            <option value="newest">Newest listed</option>
            <option value="stars">Most stars</option>
          </select>
        </label>
        <label className="filter-check">
          <input type="checkbox" name="beginner" value="1" defaultChecked={params.beginner} />
          Has beginner issues
        </label>
      </FilterForm>

      {page.items.length === 0 ? (
        <div className="empty-state">
          <h2>No repositories match those filters</h2>
          <p>Try widening the search, or browse the full catalog.</p>
          <p>
            <Link href="/repos">Clear all filters</Link>
          </p>
        </div>
      ) : (
        <>
          <ul className="repo-grid">
            {page.items.map((repo) => (
              <li key={repo.id}>
                <RepoCard repo={repo} />
              </li>
            ))}
          </ul>
          <Pagination path="/repos" params={paginationParams} nextCursor={page.nextCursor} />
        </>
      )}
    </div>
  );
}
