import Link from "next/link";

/**
 * Top announcement strip for the fixed-light MUGEN shell. Static so the home
 * page stays cacheable and needs no client JavaScript.
 */
export function AnnouncementBar() {
  return (
    <aside className="announcement-bar" aria-label="Announcement">
      <div className="shell announcement-inner">
        <span className="announcement-tag mono">NEW</span>
        <p className="announcement-text">
          OSQuest v2.0 is live — ratings, leaderboards, profiles and permanent decorations.
        </p>
        <Link className="announcement-link mono" href="/leaderboard">
          View leaderboard <span aria-hidden="true">→</span>
        </Link>
      </div>
    </aside>
  );
}
