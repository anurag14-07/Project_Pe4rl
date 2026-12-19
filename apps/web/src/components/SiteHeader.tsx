import Link from "next/link";
import { SITE_NAME } from "../lib/site";
import { ThemeToggle } from "./ThemeToggle";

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
        <Link href="/" className="brand">
          {SITE_NAME}
        </Link>
        <nav aria-label="Primary" className="primary-nav">
          {NAV.map((item) => (
            <Link key={item.href} href={item.href}>
              {item.label}
            </Link>
          ))}
        </nav>
        <ThemeToggle />
      </div>
    </header>
  );
}
