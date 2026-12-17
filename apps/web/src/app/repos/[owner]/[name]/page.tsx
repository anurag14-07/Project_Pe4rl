import { MIN_REPO_AGE_DAYS, MIN_REPO_STARS } from "@osquest/core";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FilterForm } from "@/components/FilterForm";
import { IssueRow } from "@/components/IssueRow";
import { Pagination } from "@/components/Pagination";
import { getRepoPage } from "@/lib/data";
import { parseRepoIssuesParams, type SearchParamsInput } from "@/lib/filters";
import { formatDate, formatNumber, relativeTime, repoAgeDays } from "@/lib/format";
import { canonicalUrl, pageTitle } from "@/lib/site";

interface RepoPageProps {
  readonly params: Promise<{ owner: string; name: string }>;
  readonly searchParams: Promise<SearchParamsInput>;
}

const SOURCE_NOTES: Readonly<Record<string, string>> = {
  contributor: "Top contributor",
  codeowners: "Listed in CODEOWNERS / MAINTAINERS",
  submitter: "Repository submitter",
};

export async function generateMetadata({ params }: RepoPageProps): Promise<Metadata> {
  const { owner, name } = await params;
  const repo = await getRepoPage(owner, name, { sort: "updated" });
  if (repo === null || repo.status !== "listed") {
    return { title: pageTitle("Repository not found") };
  }
  const description = repo.summary ?? repo.description ?? `${repo.fullName} on OSQuest`;
  return {
    title: pageTitle(repo.fullName),
    description,
    alternates: { canonical: canonicalUrl(`/repos/${repo.owner}/${repo.name}`) },
    openGraph: {
      title: repo.fullName,
      description,
      url: canonicalUrl(`/repos/${repo.owner}/${repo.name}`),
      type: "website",
    },
  };
}

// Queries (2, tag-cached): getRepoWithIssues(repo+maintainers/beginner agg, issues).
export default async function RepoPage({ params, searchParams }: RepoPageProps) {
  const { owner, name } = await params;
  const filters = parseRepoIssuesParams(await searchParams);
  const repo = await getRepoPage(owner, name, filters);
  if (repo === null || repo.status !== "listed") {
    notFound();
  }

  const ageDays = repoAgeDays(repo.githubCreatedAt);
  const tooYoung = ageDays < MIN_REPO_AGE_DAYS;
  const tooSmall = repo.stars < MIN_REPO_STARS;
  const ineligibleReasons = [
    tooYoung ? `younger than ${MIN_REPO_AGE_DAYS} days` : null,
    tooSmall ? `under ${MIN_REPO_STARS} stars` : null,
  ].filter((reason): reason is string => reason !== null);

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareSourceCode",
    name: repo.fullName,
    description: repo.summary ?? repo.description ?? undefined,
    url: `https://github.com/${repo.fullName}`,
    programmingLanguage: repo.primaryLanguage ?? undefined,
    license: repo.licenseSpdx ?? undefined,
    codeRepository: `https://github.com/${repo.fullName}`,
    author: { "@type": "Organization", name: repo.owner, url: `https://github.com/${repo.owner}` },
    isAccessibleForFree: true,
  };

  return (
    <div className="shell">
      <script type="application/ld+json">{JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>
      <p className="eyebrow">
        <Link href="/repos">← All repositories</Link>
      </p>
      <h1>{repo.fullName}</h1>
      <p className="lede">{repo.summary ?? repo.description ?? "No curated summary yet."}</p>
      {repo.description !== null && repo.summary !== null && repo.description !== repo.summary ? (
        <p>{repo.description}</p>
      ) : null}

      {!repo.pointsEligible ? (
        <p className="notice notice-points" role="note">
          <strong>No points for this repo.</strong> This repository is{" "}
          {ineligibleReasons.join(" and ")}, so merged work here does not earn points yet.
        </p>
      ) : null}

      <dl className="facts-grid">
        <div>
          <dt>Language</dt>
          <dd>{repo.primaryLanguage ?? "—"}</dd>
        </div>
        <div>
          <dt>Stars</dt>
          <dd className="mono">{formatNumber(repo.stars)}</dd>
        </div>
        <div>
          <dt>Forks</dt>
          <dd className="mono">{formatNumber(repo.forks)}</dd>
        </div>
        <div>
          <dt>Open issues</dt>
          <dd className="mono">{formatNumber(repo.openIssuesCount)}</dd>
        </div>
        <div>
          <dt>License</dt>
          <dd>{repo.licenseSpdx ?? "—"}</dd>
        </div>
        <div>
          <dt>Default branch</dt>
          <dd className="mono">{repo.defaultBranch}</dd>
        </div>
        <div>
          <dt>Last activity</dt>
          <dd>{relativeTime(repo.pushedAt)}</dd>
        </div>
        <div>
          <dt>Listed</dt>
          <dd>{formatDate(repo.listedAt)}</dd>
        </div>
      </dl>

      {repo.topics.length > 0 ? (
        <ul className="topic-list mono" aria-label="Topics">
          {repo.topics.map((topic, index) => {
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: server-rendered topic list, never reordered; index disambiguates repeated topics
              <li key={`${topic}-${index}`} className="chip chip-label">
                {topic}
              </li>
            );
          })}
        </ul>
      ) : null}

      <p>
        <a href={`https://github.com/${repo.fullName}`} target="_blank" rel="noreferrer">
          View on GitHub
        </a>
        {repo.isArchived ? " · Archived on GitHub" : ""}
        {repo.isFork ? " · Fork" : ""}
      </p>

      <section aria-labelledby="maintainers-heading">
        <h2 id="maintainers-heading">Maintainers</h2>
        {repo.maintainers.length === 0 ? (
          <p>No maintainers recorded yet.</p>
        ) : (
          <ul className="maintainer-list">
            {repo.maintainers.map((maintainer) => (
              <li key={`${maintainer.source}-${maintainer.login}`}>
                <a href={`https://github.com/${maintainer.login}`} target="_blank" rel="noreferrer">
                  @{maintainer.login}
                </a>
                <span className="maintainer-source">
                  {SOURCE_NOTES[maintainer.source] ?? maintainer.source}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="beginner-heading">
        <h2 id="beginner-heading">Good for beginners</h2>
        <ul>
          <li>
            <strong className="mono">{repo.beginnerIssueCount}</strong> open issue
            {repo.beginnerIssueCount === 1 ? "" : "s"} labelled “good first issue”.
          </li>
          <li>
            Last pushed {relativeTime(repo.pushedAt)} ({formatDate(repo.pushedAt)}).
          </li>
          <li>{repo.licenseSpdx ? `${repo.licenseSpdx} licensed.` : "License not recorded."}</li>
        </ul>
        <p className="maintainer-source">
          Response-time and setup notes appear here once the worker records them.
        </p>
      </section>

      <section aria-labelledby="issues-heading">
        <h2 id="issues-heading">Open issues</h2>
        <FilterForm action={`/repos/${repo.owner}/${repo.name}`}>
          <fieldset className="filter-field">
            <legend>Difficulty</legend>
            <label className="filter-check">
              <input
                type="radio"
                name="difficulty"
                value=""
                defaultChecked={filters.difficulty === undefined}
              />{" "}
              Any
            </label>
            {(["easy", "medium", "hard"] as const).map((tier) => (
              <label key={tier} className="filter-check">
                <input
                  type="radio"
                  name="difficulty"
                  value={tier}
                  defaultChecked={filters.difficulty === tier}
                />{" "}
                {tier}
              </label>
            ))}
          </fieldset>
          <label className="filter-field">
            Label
            <input
              type="search"
              name="label"
              defaultValue={filters.label ?? ""}
              placeholder="e.g. documentation"
            />
          </label>
          <label className="filter-field">
            Sort
            <select name="sort" defaultValue={filters.sort}>
              <option value="updated">Recently updated</option>
              <option value="newest">Newest first</option>
              <option value="discussed">Most discussed</option>
            </select>
          </label>
        </FilterForm>

        {repo.issues.length === 0 ? (
          <div className="empty-state">
            <p>No open issues match those filters.</p>
            <p>
              <Link href={`/repos/${repo.owner}/${repo.name}`}>Clear filters</Link>
            </p>
          </div>
        ) : (
          <>
            <ul className="issue-list">
              {repo.issues.map((issue) => (
                <li key={issue.id}>
                  <IssueRow issue={issue} pointsEligible={repo.pointsEligible} />
                </li>
              ))}
            </ul>
            <Pagination
              path={`/repos/${repo.owner}/${repo.name}`}
              params={{
                difficulty: filters.difficulty,
                label: filters.label,
                sort: filters.sort === "updated" ? undefined : filters.sort,
              }}
              nextCursor={repo.nextCursor}
            />
          </>
        )}
      </section>
    </div>
  );
}
