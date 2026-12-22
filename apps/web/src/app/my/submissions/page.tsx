import {
  InvalidCursorError,
  listUserSubmissions,
  type Page,
  type SubmissionRecord,
} from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { z } from "zod";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { Pagination } from "@/components/Pagination";
import { getClaimActor } from "@/lib/claim-auth";
import { getDb } from "@/lib/db";
import type { SearchParamsInput } from "@/lib/filters";
import { pageTitle } from "@/lib/site";
import {
  formatUtcDateTime,
  SUBMISSION_CHECK_LABELS,
  SUBMISSION_STATUS_LABELS,
  submissionStatusSummary,
  truncateText,
} from "@/lib/submission-display";

export const metadata: Metadata = {
  title: pageTitle("My submissions"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const SUBMISSIONS_PAGE_SIZE = 20;

const mySubmissionsParamsSchema = z.object({
  cursor: z.string().trim().min(1).max(4096).optional().catch(undefined),
});

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  return Array.isArray(value) ? value[0] : value;
}

function parseCursorParams(input: SearchParamsInput): string | undefined {
  const value = firstValue(input, "cursor");
  const parsed = mySubmissionsParamsSchema.parse(value !== undefined ? { cursor: value } : {});
  return parsed.cursor;
}

interface UserSubmissionsLoadResult {
  readonly page: Page<SubmissionRecord>;
  readonly invalidCursor: boolean;
}

async function loadUserSubmissions(
  userId: string,
  cursor: string | undefined,
): Promise<UserSubmissionsLoadResult> {
  const db = getDb();
  const baseInput = { userId, limit: SUBMISSIONS_PAGE_SIZE };
  try {
    return {
      page: await listUserSubmissions(db, {
        ...baseInput,
        ...(cursor !== undefined ? { cursor } : {}),
      }),
      invalidCursor: false,
    };
  } catch (error) {
    const isInvalidCursor =
      error instanceof InvalidCursorError ||
      (error instanceof Error && error.name === "InvalidCursorError");
    if (!isInvalidCursor) throw error;
    return { page: await listUserSubmissions(db, baseInput), invalidCursor: true };
  }
}

function SubmissionsGate({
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

function SubmissionCard({ submission }: Readonly<{ submission: SubmissionRecord }>) {
  const headingId = `submission-${submission.id}-heading`;
  const displayName = submission.projectName ?? submission.fullName;
  const curatorMessage =
    submission.decisionMessage !== null && submission.status !== "pending"
      ? submission.decisionMessage
      : null;
  const showRejectReason =
    submission.rejectReason !== null &&
    submission.rejectReason !== curatorMessage &&
    (submission.status === "auto_rejected" || submission.status === "rejected");
  return (
    <article className="admin-card" aria-labelledby={headingId}>
      <div className="admin-card-header">
        <h2 id={headingId}>
          <a
            href={submission.repoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="admin-card-title-link"
          >
            {displayName}
            <span aria-hidden="true"> ↗</span>
          </a>
        </h2>
        <span className="claim-status-chip" data-submission-status={submission.status}>
          {SUBMISSION_STATUS_LABELS[submission.status]}
        </span>
      </div>

      {submission.projectName !== null ? (
        <p className="admin-hint mono">{submission.fullName}</p>
      ) : null}

      <ul className="chip-row admin-chips" aria-label="Submission status">
        <li className="chip">Submitted {formatUtcDateTime(submission.createdAt)}</li>
        {submission.status === "pending" ? (
          <li className="chip">Check: {SUBMISSION_CHECK_LABELS[submission.checkState]}</li>
        ) : null}
        {submission.submitterDeclaredMaintainer ? (
          <li className="chip">Declared maintainer</li>
        ) : null}
      </ul>

      <p className="submission-summary">{submissionStatusSummary(submission)}</p>

      {curatorMessage !== null ? (
        <section className="admin-card-section" aria-label="Curator message">
          <h3>Message from the curator</h3>
          <p className="submission-pitch">{curatorMessage}</p>
        </section>
      ) : null}
      {showRejectReason ? (
        <section
          className="admin-card-section"
          aria-label={
            submission.status === "auto_rejected" ? "Automatic check result" : "Curator message"
          }
        >
          <h3>
            {submission.status === "auto_rejected"
              ? "Automatic check result"
              : "Message from the curator"}
          </h3>
          <p className="submission-pitch">{submission.rejectReason}</p>
        </section>
      ) : null}

      {submission.wantedSupport !== null ? (
        <section className="admin-card-section" aria-label="What you want from MUGEN">
          <h3>What you want from MUGEN</h3>
          <p className="submission-pitch">{submission.wantedSupport}</p>
        </section>
      ) : null}

      <section className="admin-card-section" aria-label="Description">
        <h3>Description</h3>
        <p className="submission-pitch">{submission.pitch}</p>
      </section>

      {submission.gates.length > 0 ? (
        <section className="admin-card-section" aria-label="Automated repository signals">
          <h3>Automated repository signals (advisory)</h3>
          <ul className="gate-list">
            {submission.gates.map((gate) => (
              <li key={gate.gate} data-passed={gate.passed}>
                <span className="mono">{gate.gate}</span>: {gate.passed ? "pass" : "warning"} —{" "}
                {gate.passed ? "Passed." : truncateText(gate.message, 300)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}

export default async function MySubmissionsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const access = await getClaimActor();

  if (access.kind === "unauthenticated") {
    return (
      <SubmissionsGate
        title="My submissions"
        lede="Sign in with GitHub to track the repositories you have shared."
      >
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/my/submissions" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </SubmissionsGate>
    );
  }

  if (access.kind === "banned") {
    return (
      <SubmissionsGate
        title="My submissions"
        lede="Submissions are unavailable for this account."
        notice="This account cannot submit repositories. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </SubmissionsGate>
    );
  }

  const cursor = parseCursorParams(await searchParams);
  const submissions = await loadUserSubmissions(access.actor.id, cursor);

  return (
    <div className="shell">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">My repo</p>
          <h1>My submissions</h1>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">Signed in as {access.actor.login}</span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <p className="lede">
        Track every repository you have shared, from queued checks through the curator’s decision.
        Curator messages also arrive in your in-app inbox.
      </p>

      <p className="admin-toolbar">
        <Link className="btn btn-primary" href="/my-repo">
          Share a repository
        </Link>
      </p>

      {submissions.invalidCursor ? (
        <p className="notice" role="status">
          That page link was invalid, so the first page of your submissions is shown.
        </p>
      ) : null}

      {submissions.page.items.length === 0 ? (
        <div className="empty-state">
          <h2>No submissions yet</h2>
          <p>Own a welcoming open-source repository? Share it for review.</p>
          <Link className="btn" href="/my-repo">
            Share a repository
          </Link>
        </div>
      ) : (
        <>
          <ul className="admin-list">
            {submissions.page.items.map((submission) => (
              <li key={submission.id}>
                <SubmissionCard submission={submission} />
              </li>
            ))}
          </ul>
          <Pagination path="/my/submissions" params={{}} nextCursor={submissions.page.nextCursor} />
        </>
      )}
    </div>
  );
}
