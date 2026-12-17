import Link from "next/link";
import type { IssueData } from "../lib/data";
import { formatNumber, relativeTime } from "../lib/format";
import { WorkOnButton } from "./WorkOnButton";

interface IssueRowProps {
  readonly issue: IssueData;
  readonly showRepo?: boolean;
  readonly pointsEligible?: boolean;
}

export function IssueRow({ issue, showRepo = false, pointsEligible = true }: IssueRowProps) {
  const [owner, name] = issue.repoFullName.split("/", 2) as [string, string];
  const reasonsId = `rating-reasons-${issue.id}`;
  return (
    <article className="issue-row" id={`issue-${issue.id}`}>
      <div className="issue-main">
        <h3>
          <a
            href={`https://github.com/${issue.repoFullName}/issues/${issue.number}`}
            target="_blank"
            rel="noreferrer"
          >
            {showRepo ? <span className="issue-repo mono">{issue.repoFullName} · </span> : null}
            {issue.title}
          </a>
        </h3>
        {issue.bodyExcerpt !== null && issue.bodyExcerpt.length > 0 ? (
          <p className="issue-excerpt">{issue.bodyExcerpt}</p>
        ) : null}
        {!pointsEligible ? <p className="issue-excerpt mono">No points for this repo</p> : null}
        <ul className="issue-meta mono" aria-label="Issue facts">
          <li>#{issue.number}</li>
          <li>{formatNumber(issue.commentsCount)} comments</li>
          <li>{relativeTime(issue.githubCreatedAt)}</li>
          {showRepo && issue.primaryLanguage !== null ? <li>{issue.primaryLanguage}</li> : null}
        </ul>
        <ul className="labels" aria-label="Labels">
          <li className="rating-chip-item">
            <details className="rating-disclosure">
              <summary
                className={`chip chip-${issue.difficulty} rating-chip`}
                aria-describedby={reasonsId}
              >
                {issue.rating} rating · {issue.points} pts
                <span className="rating-chip-hint" aria-hidden="true">
                  {" "}
                  ▾
                </span>
              </summary>
              <div id={reasonsId} className="rating-reasons">
                <p className="rating-reasons-title">
                  Rating {issue.rating} · {issue.points} pts · source: {issue.ratingSource}
                </p>
                {issue.ratingReasons.length > 0 ? (
                  <ul className="rating-reasons-list">
                    {issue.ratingReasons.map((reason, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: server-rendered explanation list, never reordered; index disambiguates repeated text
                      <li key={`${reason}-${index}`}>{reason}</li>
                    ))}
                  </ul>
                ) : (
                  <p>No rating explanation was recorded.</p>
                )}
              </div>
            </details>
          </li>
          {issue.labels.slice(0, 6).map((label, index) => {
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: server-rendered label list, never reordered; index disambiguates repeated labels
              <li key={`${label}-${index}`} className="chip chip-label">
                {label}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="issue-action">
        <WorkOnButton
          issueId={issue.id}
          disabled={!pointsEligible}
          disabledReason="No points for this repo"
        />
        {showRepo ? (
          <Link className="issue-repo-link" href={`/repos/${owner}/${name}`}>
            View repo
          </Link>
        ) : null}
      </div>
    </article>
  );
}
