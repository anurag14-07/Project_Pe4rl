import Link from "next/link";
import { SITE_NAME } from "../lib/site";

const NAV = [
  { href: "/", label: "Home" },
  { href: "/repos", label: "Repos" },
  { href: "/issues", label: "Issues" },
  { href: "/how-points-work", label: "How points work" },
  { href: "/claims", label: "My claims" },
  { href: "/submit", label: "Submit a repo" },
  { href: "/my/submissions", label: "My submissions" },
  { href: "/about", label: "About" },
] as const;

export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="shell header-inner">
        <Link href="/" className="brand" aria-label={`${SITE_NAME} home`}>
          <span className="brand-mark mono" aria-hidden="true">
            OQ
          </span>
          <span className="brand-name">{SITE_NAME}</span>
        </Link>
        <nav aria-label="Primary" className="primary-nav">
          {NAV.map((item) => (
            <Link key={item.href} href={item.href}>
              {item.label}
            </Link>
          ))}
        </nav>
        <Link href="/leaderboard" className="header-cta mono">
          Leaderboard <span aria-hidden="true">↗</span>
        </Link>
      </div>
    </header>
  );
}
