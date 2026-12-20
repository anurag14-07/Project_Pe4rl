import Link from "next/link";
import { GitCat } from "@/components/GitCat";
import { HomeSwitcher } from "@/components/HomeSwitcher";
import { RepoCard } from "@/components/RepoCard";
import { getTrendingRepos } from "@/lib/data";
import { SITE_TAGLINE } from "@/lib/site";

// Queries (1): listRepos(trending, limit 12) via tag-cached getTrendingRepos.
// HTML is dynamic because the proxy supplies a per-request CSP nonce; data
// caching remains in getCachedTrendingRepos (`unstable_cache`, home tag, 60s).

const QUICK_FILTERS = [
  { href: "/repos?beginner=1", label: "Beginner issues" },
  { href: "/repos?language=TypeScript", label: "TypeScript" },
  { href: "/repos?language=Python", label: "Python" },
  { href: "/repos?language=Rust", label: "Rust" },
  { href: "/repos?language=Go", label: "Go" },
  { href: "/issues?rating=500-700", label: "Starter issues (500–700)" },
] as const;

const STEPS = [
  {
    number: "01",
    title: "Pick a repo",
    body: "Every project is hand-reviewed. No dead repos, no abandoned experiments.",
    href: "/repos",
    action: "Browse repos",
  },
  {
    number: "02",
    title: "Claim an issue",
    body: "Sign in with GitHub once, claim the issue you want, and keep the rating frozen on your claim.",
    href: "/issues",
    action: "Explore issues",
  },
  {
    number: "03",
    title: "Merge your fix",
    body: "When your pull request merges and closes the issue, points land in your ledger.",
    href: "/how-points-work",
    action: "How points work",
  },
  {
    number: "04",
    title: "Level up",
    body: "Climb the leaderboard, unlock permanent decorations and show them on your profile.",
    href: "/leaderboard",
    action: "See leaderboard",
  },
] as const;

export default async function HomePage() {
  const repos = await getTrendingRepos(12);

  const reposPanel = (
    <section aria-labelledby="trending-heading">
      <div className="section-heading">
        <h2 id="trending-heading">Trending now</h2>
        <Link href="/repos" className="section-link mono">
          ALL REPOS →
        </Link>
      </div>
      {repos.length === 0 ? (
        <div className="empty-state">
          <p>No listed repositories yet. Check back soon.</p>
        </div>
      ) : (
        <ul className="repo-grid">
          {repos.map((repo) => (
            <li key={repo.id}>
              <RepoCard repo={repo} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  const overviewPanel = (
    <section aria-labelledby="overview-heading">
      <div className="section-heading">
        <h2 id="overview-heading">How OSQuest works</h2>
        <Link href="/about" className="section-link mono">
          ABOUT →
        </Link>
      </div>
      <ol className="overview-steps">
        {STEPS.map((step) => (
          <li key={step.number} className="overview-step">
            <span className="overview-step-number mono">{step.number}</span>
            <h3>{step.title}</h3>
            <p>{step.body}</p>
            <Link href={step.href} className="section-link mono">
              {step.action} →
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );

  return (
    <div className="shell home-page">
      <section className="hero" aria-labelledby="hero-heading">
        <div className="hero-copy">
          <p className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            Hand-curated open source
          </p>
          <h1 id="hero-heading">{SITE_TAGLINE}</h1>
          <p className="lede hero-lede">
            Browse real, actively maintained projects, pick an issue sized for you, and — once you
            have a GitHub login — claim it. Merged work earns points.
          </p>
          <div className="hero-actions">
            <Link href="/issues" className="btn btn-primary">
              Browse issues <span aria-hidden="true">→</span>
            </Link>
            <Link href="/leaderboard" className="btn">
              View leaderboard
            </Link>
          </div>
          <nav className="quick-filters" aria-label="Quick filters">
            {QUICK_FILTERS.map((filter) => (
              <Link key={filter.href} href={filter.href}>
                {filter.label}
              </Link>
            ))}
          </nav>
        </div>
        <div className="hero-art">
          <div className="hero-art-frame">
            <GitCat />
            <span className="hero-art-label mono">GIT CAT / ONLINE</span>
          </div>
        </div>
      </section>

      <HomeSwitcher repos={reposPanel} overview={overviewPanel} />
    </div>
  );
}
