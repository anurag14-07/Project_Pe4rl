import Link from "next/link";
import type { RepoCardData } from "../lib/data";
import { formatNumber, relativeTime } from "../lib/format";

export function RepoCard({ repo }: Readonly<{ repo: RepoCardData }>) {
  const summary = repo.summary ?? repo.description ?? "No curated summary yet.";
  return (
    <article className="repo-card">
      <h3>
        <Link href={`/repos/${repo.owner}/${repo.name}`}>{repo.fullName}</Link>
      </h3>
      <p className="card-summary">{summary}</p>
      <ul className="card-meta mono" aria-label="Repository facts">
        {repo.primaryLanguage !== null ? <li>{repo.primaryLanguage}</li> : null}
        <li>{formatNumber(repo.stars)} stars</li>
        <li>{formatNumber(repo.openIssuesCount)} open issues</li>
        <li>{formatNumber(repo.beginnerIssueCount)} beginner</li>
        {repo.licenseSpdx !== null ? <li className="badge-license">{repo.licenseSpdx}</li> : null}
        <li>active {relativeTime(repo.pushedAt)}</li>
      </ul>
    </article>
  );
}
