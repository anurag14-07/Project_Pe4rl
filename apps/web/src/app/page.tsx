import Link from "next/link";
import { OctocatStage } from "@/components/OctocatStage";
import { PaperHero } from "@/components/PaperHero";
import { RepoExplorer } from "@/components/RepoExplorer";
import { getHomeStageIssues, getTrendingRepos } from "@/lib/data";

// Queries (2): listRepos(trending, limit 24) and listIssues(open, newest, limit 6),
// both tag-cached (`home`, `issues`) with a 60s revalidate. The page HTML is
// dynamic only because the proxy supplies a per-request CSP nonce.

const STEPS = [
  {
    number: "01",
    title: "Pick a repo",
    body: "Hand-reviewed projects only.",
    href: "/repos",
  },
  {
    number: "02",
    title: "Claim an issue",
    body: "Sign in with GitHub; the rating freezes.",
    href: "/issues",
  },
  {
    number: "03",
    title: "Ship the fix",
    body: "Open a pull request that closes it.",
    href: "/how-points-work",
  },
  {
    number: "04",
    title: "Earn points",
    body: "Merged work lands in your ledger.",
    href: "/leaderboard",
  },
] as const;

export default async function HomePage() {
  const [repos, issues] = await Promise.all([getTrendingRepos(24), getHomeStageIssues(6)]);

  return (
    <div className="paper-home">
      <PaperHero />

      <section
        id="companion-stage"
        className="paper-stage"
        aria-labelledby="companion-stage-heading"
      >
        <div className="paper-stage-copy">
          <p className="paper-eyebrow">
            <span className="paper-eyebrow-index">01</span>
            <span aria-hidden="true"> / </span>
            <span>Open source companion</span>
          </p>

          <h2 id="companion-stage-heading" className="paper-stage-heading">
            <span>Pick your first issue.</span>
            <span className="paper-stage-heading-muted">Here’s how</span>
            <span className="paper-stage-heading-muted">to ship it.</span>
          </h2>

          <p className="paper-stage-lede">
            Every featured repository comes with open issues rated for effort. Cycle through the
            stage or open the issue explorer to claim your first pull request with confidence.
          </p>

          <ol className="paper-step-list">
            {STEPS.map((step) => (
              <li key={step.number}>
                <Link className="paper-step" href={step.href}>
                  <span className="paper-step-number">{step.number}</span>
                  <span className="paper-step-text">
                    <strong>{step.title}</strong>
                    <span>{step.body}</span>
                  </span>
                  <span className="paper-step-arrow" aria-hidden="true">
                    →
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </div>

        <OctocatStage issues={issues} />
      </section>

      <RepoExplorer repos={repos} />
    </div>
  );
}
