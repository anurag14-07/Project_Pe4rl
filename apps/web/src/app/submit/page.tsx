import type { Metadata } from "next";
import type { ReactNode } from "react";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { SubmissionForm } from "@/components/SubmissionForm";
import { getClaimActor } from "@/lib/claim-auth";
import { pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Submit a repository"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function SubmitGate({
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
      <p className="eyebrow">Submit</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

export default async function SubmitPage() {
  const access = await getClaimActor();

  if (access.kind === "unauthenticated") {
    return (
      <SubmitGate
        title="Submit a repository"
        lede="Sign in with GitHub to suggest an open-source repository for OSQuest."
      >
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/submit" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </SubmitGate>
    );
  }

  if (access.kind === "banned") {
    return (
      <SubmitGate
        title="Submit a repository"
        lede="Submissions are unavailable for this account."
        notice="This account cannot submit repositories. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </SubmitGate>
    );
  }

  return (
    <div className="shell submit-page">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">Submit</p>
          <h1>Submit a repository</h1>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">Signed in as {access.actor.login}</span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <p className="lede">
        Suggest a public, actively maintained repository with beginner-friendly issues. A curator
        reviews every submission; the database records each decision.
      </p>

      <section className="submit-guidelines" aria-labelledby="submit-guidelines-heading">
        <h2 id="submit-guidelines-heading">What gets past the automatic checks</h2>
        <ul>
          <li>A license file on the default branch.</li>
          <li>Not archived and not a fork.</li>
          <li>A push within the last 12 months.</li>
          <li>At least 3 open issues.</li>
          <li>A README file on the default branch.</li>
        </ul>
        <p className="admin-hint">
          Repository checks run in the background after submission. Follow progress, rejection
          reasons and decisions on <a href="/my/submissions">My submissions</a>.
        </p>
      </section>

      <SubmissionForm />
    </div>
  );
}
