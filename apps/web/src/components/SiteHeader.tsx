import Link from "next/link";
import type { Viewer } from "@/lib/viewer";
import { NotificationInbox } from "./NotificationInbox";

export interface SiteHeaderProps {
  /** Freshly resolved viewer from the root layout; never a security boundary. */
  readonly viewer?: Viewer | null;
  /** Streamed viewer lookup: keep the static navigation visible, placeholder the account. */
  readonly pending?: boolean;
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
 * Sticky pill navigation for the public site. Every destination is a real
 * route; Admin appears only when the layout resolved a fresh verified admin.
 * Signed-out visitors get the GitHub login CTA, signed-in viewers get the
 * avatar that opens their in-app notification inbox. Dashboard is always the
 * `/dashboard` claims tracker and handles the signed-in/signed-out state itself.
 */
export function SiteHeader({ viewer = null, pending = false }: SiteHeaderProps) {
  return (
    <header className="site-header">
      <nav className="site-header-nav" aria-label="Primary navigation">
        <Link className="site-nav-brand" href="/">
          MUGEN
        </Link>
        <span className="site-nav-links">
          <Link className="site-nav-link site-nav-link-accent" href="/projects">
            Projects
          </Link>
          <Link className="site-nav-link" href="/my-repo">
            My repo
          </Link>
          <Link className="site-nav-link" href="/dashboard">
            Dashboard
          </Link>
          <Link className="site-nav-link" href="/about">
            About
          </Link>
          {viewer?.isAdmin === true ? (
            <Link className="site-nav-link" href="/admin">
              Admin
            </Link>
          ) : null}
        </span>
        <span className="site-nav-account">
          {pending ? (
            <span className="site-nav-account-skeleton" aria-hidden="true" />
          ) : viewer === null ? (
            <Link className="site-nav-cta" href="/login" aria-label="GitHub login">
              <GitHubMark />
              <span>GitHub login</span>
            </Link>
          ) : (
            <NotificationInbox viewer={{ login: viewer.login, avatarUrl: viewer.avatarUrl }} />
          )}
        </span>
      </nav>
    </header>
  );
}
