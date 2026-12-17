import type { Metadata } from "next";
import { canonicalUrl, pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("About"),
  description: "What OSQuest is, how repositories are curated, and who it is for.",
  alternates: { canonical: canonicalUrl("/about") },
};

export default function AboutPage() {
  return (
    <div className="shell prose">
      <h1>About OSQuest</h1>
      <p className="lede">
        OSQuest is a hand-curated catalog of open-source repositories that welcome new contributors
        — with their open issues, difficulty, and points in one place.
      </p>
      <h2>How curation works</h2>
      <p>
        Repositories are submitted by maintainers and reviewed by a human before listing. The worker
        keeps facts, maintainers, and issues fresh from GitHub in the background; this website only
        ever reads the local database, so pages load without waiting on GitHub.
      </p>
      <h2>Claiming work</h2>
      <p>
        Browsing is free and needs no account. When you find an issue you want to solve, “Work on
        this” starts a claim after GitHub login; when your pull request merges and closes the issue,
        you earn the points frozen on that issue.
      </p>
      <h2>Points</h2>
      <p>
        Points reward difficulty and merged results. The exact rules live on the{" "}
        <a href="/how-points-work">How points work</a> page.
      </p>
    </div>
  );
}
