import Link from "next/link";
import { RepoCard } from "@/components/RepoCard";
import { getTrendingRepos } from "@/lib/data";
import { SITE_TAGLINE } from "@/lib/site";

// Queries (1): listRepos(trending, limit 12) via tag-cached getTrendingRepos.
export const revalidate = 60;

const QUICK_FILTERS = [
  { href: "/repos?beginner=1", label: "Beginner issues" },
  { href: "/repos?language=TypeScript", label: "TypeScript" },
  { href: "/repos?language=Python", label: "Python" },
  { href: "/repos?language=Rust", label: "Rust" },
  { href: "/repos?language=Go", label: "Go" },
  { href: "/issues?rating=500-700", label: "Starter issues (500–700)" },
] as const;

export default async function HomePage() {
  const repos = await getTrendingRepos(12);
  return (
    <div className="shell">
      <p className="eyebrow">Hand-curated open source</p>
      <h1>{SITE_TAGLINE}</h1>
      <p className="lede">
        Browse real, actively maintained projects, pick an issue sized for you, and — once you have
        a GitHub login — claim it. Merged work earns points.
      </p>
      <nav className="quick-filters" aria-label="Quick filters">
        {QUICK_FILTERS.map((filter) => (
          <Link key={filter.href} href={filter.href}>
            {filter.label}
          </Link>
        ))}
      </nav>

      <section aria-labelledby="trending-heading">
        <h2 id="trending-heading">Trending now</h2>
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
    </div>
  );
}
