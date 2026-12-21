import Link from "next/link";

export interface SiteHeaderProps {
  /** Server-rendered only for verified admins; never a security boundary. */
  readonly showAdminPanel?: boolean;
}

function GitHubMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="site-nav-github">
      <path
        fill="currentColor"
        d="M12 1.27a11 11 0 0 0-3.48 21.46c.55.09.73-.28.73-.55v-1.84c-3.03.64-3.67-1.46-3.67-1.46-.55-1.29-1.28-1.65-1.28-1.65-.92-.65.1-.65.1-.65 1.1 0 1.73 1.1 1.73 1.1.92 1.65 2.57 1.2 3.21.92a2.16 2.16 0 0 1 .64-1.47c-2.47-.27-5.04-1.19-5.04-5.5 0-1.1.46-2.1 1.2-2.84a3.76 3.76 0 0 1 0-2.93s.91-.28 3.11 1.1a10.7 10.7 0 0 1 5.5 0c2.1-1.38 3.02-1.1 3.02-1.1a3.76 3.76 0 0 1 0 2.93c.83.74 1.2 1.74 1.2 2.94 0 4.21-2.57 5.13-5.04 5.4.45.37.82.92.82 2.02v3.03c0 .27.18.64.73.55A11 11 0 0 0 12 1.27"
      />
    </svg>
  );
}

/**
 * Sticky floating pill navigation for the public site. It is plain
 * server-rendered HTML: every destination is a real route, and the admin
 * shortcut appears only when the layout already verified the visitor.
 */
export function SiteHeader({ showAdminPanel = false }: SiteHeaderProps) {
  return (
    <header className="site-header">
      <nav className="site-header-nav" aria-label="Primary navigation">
        <Link className="site-nav-brand" href="/">
          MUGEN
        </Link>
        <Link className="site-nav-link site-nav-link-accent" href="/repos">
          Projects
        </Link>
        <Link className="site-nav-link" href="/issues">
          Issues
        </Link>
        <Link className="site-nav-link" href="/leaderboard">
          Leaderboard
        </Link>
        <Link className="site-nav-link" href="/about">
          About
        </Link>
        {showAdminPanel ? (
          <Link className="site-nav-link" href="/admin">
            Admin
          </Link>
        ) : null}
        <Link className="site-nav-cta" href="/login" aria-label="GitHub login">
          <GitHubMark />
          <span>GitHub login</span>
        </Link>
      </nav>
    </header>
  );
}
