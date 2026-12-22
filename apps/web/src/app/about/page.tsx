import type { Metadata } from "next";
import Link from "next/link";
import { canonicalUrl, pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("About"),
  description:
    "What MUGEN is, how repositories are curated, how EXP works, how to share your own project, and how in-app notifications keep you posted.",
  alternates: { canonical: canonicalUrl("/about") },
};

export default function AboutPage() {
  return (
    <div className="shell prose">
      <h1>About MUGEN</h1>
      <p className="lede">
        MUGEN is a hand-curated network of open-source repositories that welcome new contributors.
        Explore projects, claim a real issue, share your own repository, and earn EXP when your
        merged work closes the loop.
      </p>

      <h2>A network of welcoming projects</h2>
      <p>
        Repositories are connected in one browsable map. Visit{" "}
        <Link href="/projects">Projects</Link> to explore every listed repository and its open
        issues, without signing in. Every page reads only MUGEN&apos;s local database, so browsing
        stays fast and never waits on GitHub.
      </p>

      <h2>Human curation</h2>
      <p>
        Repositories are shared by their owners and reviewed by a human before listing. The worker
        keeps facts, maintainers, and issues fresh from GitHub in the background, and quality checks
        give curators advisory context rather than automatic rejection. A person makes the final
        call and explains it in a decision message.
      </p>

      <h2>Share your own project</h2>
      <p>
        Owners can submit a repository from <Link href="/my-repo">My repo</Link>. You paste the
        GitHub link, describe the project, and say what kind of help you want from the MUGEN
        community. MUGEN checks ownership and whether the repository is public, then a curator
        reviews it. You can follow the review status live from My repo and{" "}
        <Link href="/my/submissions">My submissions</Link>.
      </p>

      <h2>Claims and EXP</h2>
      <p>
        Browsing is free and needs no account. When you find an issue you want to solve, “Work on
        this” starts a claim after GitHub login. When your pull request merges and closes the issue,
        you earn the EXP frozen on that claim. Ratings, tiers, and leaderboard positions reward
        merged results, and the full rules live on the{" "}
        <Link href="/how-points-work">How EXP works</Link> page.
      </p>

      <h2>In-app notifications</h2>
      <p>
        Updates such as earned EXP, curator decisions on your submissions, and messages from site
        admins arrive in your in-app notification inbox, which opens from the avatar in the header.
        Public pages stay account-free for visitors.
      </p>

      <h2>Built in the open</h2>
      <p>
        MUGEN is a small project with a deliberately simple stack: a Next.js site that reads
        Postgres, a background worker that talks to GitHub, and a pure TypeScript core for ratings,
        EXP, and ranking rules. Read the <Link href="/privacy">Privacy policy</Link> or{" "}
        <Link href="/terms">Terms of use</Link> for how your data is handled.
      </p>
    </div>
  );
}
