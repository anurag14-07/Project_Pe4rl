import Link from "next/link";
import type { ReactNode } from "react";

export interface PaperFooterProps {
  readonly showAdminPanel?: boolean;
  /** Optional streamed admin shortcut slot (e.g. a Suspense-wrapped viewer link). */
  readonly adminLink?: ReactNode;
}

const WORKSPACE_LINKS = [
  { href: "/projects", label: "Projects" },
  { href: "/issues", label: "Issue explorer" },
  { href: "/leaderboard", label: "Leaderboard" },
  { href: "/points", label: "EXP history" },
  { href: "/dashboard", label: "Dashboard" },
] as const;

const RESOURCE_LINKS = [
  { href: "/how-points-work", label: "How EXP works" },
  { href: "/my-repo", label: "My repo" },
  { href: "/about", label: "About MUGEN" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
] as const;

const ACCOUNT_LINKS = [
  { href: "/login", label: "Sign in with GitHub" },
  { href: "/settings/profile", label: "Profile settings" },
  { href: "/settings/account", label: "Account settings" },
  { href: "/my/submissions", label: "My submissions" },
] as const;

/**
 * Editorial footer for the public site. It only links to routes that exist and
 * never claims a system status it cannot observe from the web app.
 */
export function PaperFooter({ showAdminPanel = false, adminLink = null }: PaperFooterProps) {
  return (
    <footer className="paper-footer">
      <div className="paper-footer-inner">
        <div className="paper-footer-brand">
          <p className="paper-footer-logo">
            <span className="paper-footer-mark" aria-hidden="true">
              M
            </span>
            <span className="paper-footer-name">MUGEN</span>
            <span className="paper-footer-tagline">· Open Source Companion</span>
          </p>
          <p className="paper-footer-copy">
            Discover active open-source repositories, inspect curated starter issues, and ship your
            next pull request with confidence.
          </p>
          <p className="paper-footer-status">
            <span className="paper-status-dot" aria-hidden="true" />
            Postgres-backed catalog · GitHub sync via worker
          </p>
        </div>

        <nav className="paper-footer-col" aria-label="Workspace">
          <span className="paper-footer-heading">Workspace</span>
          {WORKSPACE_LINKS.map((link) => (
            <Link key={link.href} href={link.href}>
              {link.label}
            </Link>
          ))}
        </nav>

        <nav className="paper-footer-col" aria-label="Resources">
          <span className="paper-footer-heading">Resources</span>
          {RESOURCE_LINKS.map((link) => (
            <Link key={link.href} href={link.href}>
              {link.label}
            </Link>
          ))}
        </nav>

        <nav className="paper-footer-col" aria-label="Account">
          <span className="paper-footer-heading">Account</span>
          {ACCOUNT_LINKS.map((link) => (
            <Link key={link.href} href={link.href}>
              {link.label}
            </Link>
          ))}
          {showAdminPanel ? <Link href="/admin">Admin panel</Link> : adminLink}
        </nav>
      </div>

      <div className="paper-footer-bottom">
        <div className="paper-footer-bottom-inner">
          <span>© 2026 MUGEN Open Source. Hand-curated, never scraped.</span>
          <span className="paper-footer-legal">
            <Link href="/privacy">Privacy</Link>
            <Link href="/terms">Terms</Link>
            <Link href="/about">About</Link>
          </span>
        </div>
      </div>
    </footer>
  );
}
