import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { SubmissionForm } from "@/components/SubmissionForm";
import { getClaimActor } from "@/lib/claim-auth";
import { pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("My repo"),
  description:
    "Share your own open-source project with MUGEN: list a repository, surface starter issues, and give contributors a clear way to earn EXP.",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const SHARE_STEPS = [
  {
    title: "Sign in with GitHub",
    body: "We match the repository link against your GitHub username, so you can only submit repositories you own.",
  },
  {
    title: "Paste your GitHub link",
    body: "Use the format https://github.com/owner/repo. Repository owners and organizations are checked instantly without a GitHub call.",
  },
  {
    title: "Describe the project",
    body: "Enter a project name and a short description: what it does, who it is for, and how newcomers can start contributing.",
  },
  {
    title: "Tell us what you want",
    body: "Ask for what MUGEN can realistically help with — more contributors, issue triage, documentation, or visibility for good first issues.",
  },
  {
    title: "Automated availability check",
    body: "A background worker verifies the repository exists and is public. Private repositories and missing repositories are rejected; quality signals are advisory notes for the reviewer.",
  },
  {
    title: "Curator decision in-app",
    body: "A curator selects or rejects your project and sends a message straight to your MUGEN inbox.",
  },
] as const;

const SUPPORT_POINTS = [
  "A hand-reviewed listing in the public Projects explorer and searchable repository catalog.",
  "Open issues rated for difficulty and surfaced to contributors looking for their next pull request.",
  "EXP rewards for contributors when their merged pull request closes an issue you share.",
  "Beginner-friendly filtering by language, topic, and good first issues.",
  "In-app notifications for decisions and updates, with every decision recorded in the database.",
] as const;

function MyRepoGate({
  title,
  lede,
  notice,
  children,
}: Readonly<{
  title: string;
  lede: string;
  notice?: string;
  children: ReactNode;
}>) {
  return (
    <div className="shell admin-gate">
      <p className="eyebrow">My repo</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

export default async function MyRepoPage() {
  const access = await getClaimActor();

  if (access.kind === "unauthenticated") {
    return (
      <MyRepoGate
        title="Share your own project"
        lede="Sign in with GitHub to submit a repository you own to MUGEN and track its review."
      >
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/my-repo" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </MyRepoGate>
    );
  }

  if (access.kind === "banned") {
    return (
      <MyRepoGate
        title="Share your own project"
        lede="Submissions are unavailable for this account."
        notice="This account cannot submit repositories. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </MyRepoGate>
    );
  }

  return (
    <div className="shell my-repo-page">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">My repo</p>
          <h1>Share your own project</h1>
          <p className="lede">
            Bring your open-source repository to MUGEN. Submit it once; we verify it exists, a
            curator reviews the fit, and every update arrives in your in-app inbox.
          </p>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">Signed in as {access.actor.login}</span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <div className="my-repo-grid">
        <div className="my-repo-guide">
          <section className="my-repo-card" aria-labelledby="my-repo-steps-heading">
            <p className="eyebrow">How it works</p>
            <h2 id="my-repo-steps-heading">How to share your own project</h2>
            <ol className="my-repo-steps">
              {SHARE_STEPS.map((step, index) => (
                <li key={step.title}>
                  <span className="my-repo-step-number mono" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <div>
                    <h3>{step.title}</h3>
                    <p>{step.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <section className="my-repo-card" aria-labelledby="my-repo-help-heading">
            <p className="eyebrow">What you get</p>
            <h2 id="my-repo-help-heading">How MUGEN can help your project</h2>
            <ul className="my-repo-benefits">
              {SUPPORT_POINTS.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </section>
        </div>

        <section className="my-repo-card my-repo-form-panel" aria-labelledby="my-repo-form-heading">
          <p className="eyebrow">Submission form</p>
          <h2 id="my-repo-form-heading">Tell us about your repository</h2>
          <p className="my-repo-form-lede">
            All four fields are required. Your GitHub link must point to a public repository owned
            by <strong>@{access.actor.login}</strong>.
          </p>
          <SubmissionForm submitterLogin={access.actor.login} />
          <p className="my-repo-form-foot">
            Already submitted? Check progress on <Link href="/my/submissions">My submissions</Link>.
          </p>
        </section>
      </div>
    </div>
  );
}
