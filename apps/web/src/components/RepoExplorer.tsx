"use client";

import Link from "next/link";
import { useId, useMemo, useState } from "react";
import type { RepoCardData } from "@/lib/data";
import { formatNumber, languageColorClass } from "@/lib/format";
import {
  catalogHref,
  type ExplorerSort,
  filterAndSortRepos,
  languageOptions,
  repoDetailHref,
} from "@/lib/repo-explorer";

interface RepoExplorerProps {
  readonly repos: readonly RepoCardData[];
}

const PAGE_SIZE = 9;

const SORT_LABELS: Readonly<Record<ExplorerSort, string>> = {
  stars: "Sort: Most stars",
  beginner: "Sort: Beginner friendly",
  recent: "Sort: Recently updated",
};

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="paper-search-icon">
      <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <path
        d="M16 16l4.5 4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Filterable repository explorer preview. Filtering happens in the browser for
 * instant feedback over the server-rendered slice; the "open in catalog" link
 * carries the same filters to the URL-driven, paginated `/repos` view.
 */
export function RepoExplorer({ repos }: RepoExplorerProps) {
  const searchId = useId();
  const sortId = useId();
  const [query, setQuery] = useState("");
  const [language, setLanguage] = useState("All");
  const [beginnerOnly, setBeginnerOnly] = useState(false);
  const [sort, setSort] = useState<ExplorerSort>("stars");
  const [showAll, setShowAll] = useState(false);

  const languages = useMemo(() => languageOptions(repos), [repos]);
  const filtered = useMemo(
    () => filterAndSortRepos(repos, { query, language, beginnerOnly, sort }),
    [repos, query, language, beginnerOnly, sort],
  );

  const visible = showAll ? filtered : filtered.slice(0, PAGE_SIZE);
  const remaining = filtered.length - PAGE_SIZE;
  const filters = { query, language, beginnerOnly, sort } as const;

  function resetFilters(): void {
    setQuery("");
    setLanguage("All");
    setBeginnerOnly(false);
    setSort("stars");
    setShowAll(false);
  }

  return (
    <section id="repo-explorer" className="paper-explorer" aria-labelledby="repo-explorer-heading">
      <div className="paper-explorer-head">
        <div className="paper-explorer-copy">
          <span className="paper-eyebrow paper-eyebrow-accent">Custom explorer</span>
          <h2 id="repo-explorer-heading" className="paper-section-title">
            Filter repositories by your choice
          </h2>
          <p className="paper-explorer-lede">
            Narrow down open-source projects by language, topic, or beginner-friendly issues.
          </p>
        </div>
        <div className="paper-explorer-head-meta">
          <span className="paper-count-badge">
            Showing {visible.length} of {filtered.length} repositories
          </span>
          <Link className="paper-text-link" href={catalogHref(filters)}>
            Open in catalog <span aria-hidden="true">→</span>
          </Link>
        </div>
      </div>

      <div className="paper-filter-card">
        <div className="paper-filter-row">
          <div className="paper-search">
            <SearchIcon />
            <label className="visually-hidden" htmlFor={searchId}>
              Search repositories
            </label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search repositories, stacks, or topics…"
            />
          </div>

          <div className="paper-filter-actions">
            <button
              type="button"
              className={beginnerOnly ? "paper-toggle is-on" : "paper-toggle"}
              aria-pressed={beginnerOnly}
              onClick={() => setBeginnerOnly((value) => !value)}
            >
              <span className="paper-status-dot" aria-hidden="true" />
              Good first issues
            </button>

            <label className="visually-hidden" htmlFor={sortId}>
              Sort repositories
            </label>
            <select
              id={sortId}
              className="paper-select"
              value={sort}
              onChange={(event) => setSort(event.target.value as ExplorerSort)}
            >
              {(Object.keys(SORT_LABELS) as ExplorerSort[]).map((value) => (
                <option key={value} value={value}>
                  {SORT_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <fieldset className="paper-pill-fieldset">
          <legend className="visually-hidden">Filter by language</legend>
          <div className="paper-pill-row">
            <button
              type="button"
              className={language === "All" ? "paper-pill is-active" : "paper-pill"}
              aria-pressed={language === "All"}
              onClick={() => setLanguage("All")}
            >
              All
            </button>
            {languages.map((name) => (
              <button
                key={name}
                type="button"
                className={language === name ? "paper-pill is-active" : "paper-pill"}
                aria-pressed={language === name}
                onClick={() => setLanguage(name)}
              >
                {name}
              </button>
            ))}
          </div>
        </fieldset>
      </div>

      {filtered.length === 0 ? (
        <div className="paper-empty">
          <span className="paper-empty-mark" aria-hidden="true">
            ∅
          </span>
          <h3>No matching repositories</h3>
          <p>Try clearing a language filter or searching for a broader keyword.</p>
          <button type="button" className="paper-btn paper-btn-primary" onClick={resetFilters}>
            Reset all filters
          </button>
        </div>
      ) : (
        <>
          <div className="paper-repo-grid">
            {visible.map((repo) => {
              const href = repoDetailHref(repo.fullName);
              const summary = repo.summary ?? repo.description ?? "No curated summary yet.";
              return (
                <article className="paper-repo-card" key={repo.id}>
                  <div className="paper-repo-head">
                    <Link className="paper-repo-name" href={href}>
                      {repo.fullName}
                    </Link>
                    <span className="paper-repo-lang">
                      <span
                        className={`paper-lang-dot ${languageColorClass(repo.primaryLanguage)}`}
                        aria-hidden="true"
                      />
                      {repo.primaryLanguage ?? "Unknown"}
                    </span>
                  </div>

                  <p className="paper-repo-summary">{summary}</p>

                  {repo.topics.length > 0 ? (
                    <ul className="paper-topic-row" aria-label="Topics">
                      {repo.topics.slice(0, 3).map((topic) => (
                        <li key={topic}>{topic}</li>
                      ))}
                    </ul>
                  ) : null}

                  <div className="paper-repo-foot">
                    <span className="paper-repo-stats">
                      <span>
                        <span aria-hidden="true">★</span> {formatNumber(repo.stars)}
                        <span className="visually-hidden"> stars</span>
                      </span>
                      <span className={repo.beginnerIssueCount > 0 ? "paper-accent" : undefined}>
                        {repo.beginnerIssueCount} starter
                      </span>
                    </span>
                    <Link className="paper-repo-inspect" href={href}>
                      Inspect
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>

          {remaining > 0 || showAll ? (
            <div className="paper-see-more">
              <button
                type="button"
                className="paper-btn paper-btn-secondary"
                onClick={() => setShowAll((value) => !value)}
              >
                {showAll ? "Show fewer repositories" : `See more repositories (${remaining})`}
                <svg
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  focusable="false"
                  className="paper-icon"
                >
                  <path
                    d={showAll ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
