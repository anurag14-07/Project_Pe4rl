import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { FilterForm } from "@/components/FilterForm";
import { ProjectsResults, ProjectsSkeleton } from "@/components/ProjectCatalog";
import { getFacets } from "@/lib/data";
import {
  parseRepoCatalogParams,
  REPOS_PAGE_SIZE,
  type RepoCatalogParams,
  repoCatalogHref,
  type SearchParamsInput,
} from "@/lib/filters";
import { formatNumber } from "@/lib/format";
import { canonicalUrl, pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Projects"),
  description:
    "Search and filter hand-curated open-source repositories by language, topic, license, activity, and beginner-friendly issues.",
  alternates: { canonical: canonicalUrl("/projects") },
};

const ACTIVE_FILTER_LABELS: Readonly<Record<string, string>> = {
  q: "Search",
  language: "Language",
  topic: "Topic",
  license: "License",
  minStars: "Min stars",
  pushedWithinDays: "Active within",
  beginner: "Beginner issues",
  sort: "Sort",
};

function activeChips(params: RepoCatalogParams): { key: string; label: string }[] {
  const chips: { key: string; label: string }[] = [];
  if (params.q !== undefined) chips.push({ key: "q", label: `“${params.q}”` });
  if (params.language !== undefined) chips.push({ key: "language", label: params.language });
  if (params.topic !== undefined) chips.push({ key: "topic", label: `#${params.topic}` });
  if (params.license !== undefined) chips.push({ key: "license", label: params.license });
  if (params.minStars !== undefined) {
    chips.push({ key: "minStars", label: `${formatNumber(params.minStars)}+ stars` });
  }
  if (params.pushedWithinDays !== undefined) {
    chips.push({ key: "pushedWithinDays", label: `active within ${params.pushedWithinDays} days` });
  }
  if (params.beginner) chips.push({ key: "beginner", label: "Beginner issues" });
  if (params.sort !== "trending") chips.push({ key: "sort", label: `sort: ${params.sort}` });
  return chips;
}

function hrefWithoutFilter(params: RepoCatalogParams, key: string): string {
  const canonical = repoCatalogHref(params);
  const queryString = canonical.includes("?") ? canonical.slice(canonical.indexOf("?") + 1) : "";
  const query = new URLSearchParams(queryString);
  query.delete(key);
  const next = query.toString();
  return next.length > 0 ? `/projects?${next}` : "/projects";
}

export default async function ProjectsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const params = parseRepoCatalogParams(await searchParams);
  const facets = await getFacets();
  const chips = activeChips(params);

  return (
    <div className="paper-home paper-projects">
      <section className="paper-explorer project-catalog" aria-labelledby="projects-heading">
        <div className="paper-explorer-head">
          <div className="paper-explorer-copy">
            <span className="paper-eyebrow paper-eyebrow-accent">Repository catalog</span>
            <h1 id="projects-heading" className="paper-section-title">
              Find your next open-source project
            </h1>
            <p className="paper-explorer-lede">
              Search every hand-reviewed repository by language, topic, license, activity, and
              beginner-friendly issues.
            </p>
          </div>
          <div className="paper-explorer-head-meta">
            <span className="paper-count-badge">{REPOS_PAGE_SIZE} repositories per page</span>
          </div>
        </div>

        <FilterForm action="/projects" className="project-filter-shell">
          <label className="filter-field project-search-field">
            Search projects
            <input
              type="search"
              name="q"
              defaultValue={params.q ?? ""}
              placeholder="Name, description, summary, language, or topic…"
              maxLength={200}
              autoComplete="off"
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
              max={1_000_000}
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

        {chips.length > 0 ? (
          <section className="project-active-filters" aria-label="Active filters">
            <span className="project-active-label mono">Active filters</span>
            <ul className="project-chip-row">
              {chips.map((chip) => (
                <li key={chip.key} className="project-chip">
                  <span>
                    {ACTIVE_FILTER_LABELS[chip.key] ?? chip.key}: {chip.label}
                  </span>
                  <Link
                    href={hrefWithoutFilter(params, chip.key)}
                    aria-label={`Remove ${ACTIVE_FILTER_LABELS[chip.key] ?? chip.key} filter`}
                    className="project-chip-remove"
                  >
                    ×
                  </Link>
                </li>
              ))}
            </ul>
            <Link className="paper-text-link" href="/projects">
              Clear all filters
            </Link>
          </section>
        ) : null}

        <Suspense fallback={<ProjectsSkeleton />}>
          <ProjectsResults params={params} />
        </Suspense>
      </section>
    </div>
  );
}
