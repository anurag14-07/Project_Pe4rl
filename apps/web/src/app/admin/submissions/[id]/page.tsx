import type { SubmissionGateResult } from "@osquest/core";
import { getSubmissionForReview, type SubmissionDetail } from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { z } from "zod";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { AdminNav } from "@/components/AdminNav";
import { AdminSubmissionReviewActions } from "@/components/AdminSubmissionReviewActions";
import { getDb } from "@/lib/db";
import { formatNumber } from "@/lib/format";
import { getReviewerActor } from "@/lib/reviewer-auth";
import { pageTitle } from "@/lib/site";
import {
  formatUtcDateTime,
  SUBMISSION_CHECK_LABELS,
  SUBMISSION_STATUS_LABELS,
} from "@/lib/submission-display";

export const metadata: Metadata = {
  title: pageTitle("Recommendation detail"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const submissionIdSchema = z.string().regex(UUID_PATTERN);

function DetailGate({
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
    <div className="shell admin-gate admin-console">
      <p className="eyebrow">Recommendations</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

function GateList({ gates }: Readonly<{ gates: readonly SubmissionGateResult[] }>) {
  if (gates.length === 0) {
    return <p className="admin-hint">No automated repository signals are stored yet.</p>;
  }
  return (
    <>
      <p className="admin-hint">
        Signals are advisory: failed checks warn you about repository quality but never block a
        curator decision.
      </p>
      <ul className="gate-list">
        {gates.map((gate) => (
          <li key={gate.gate} data-passed={gate.passed}>
            <span className="mono">{gate.gate}</span>: {gate.passed ? "pass" : "advisory warning"} —{" "}
            {gate.message}
          </li>
        ))}
      </ul>
    </>
  );
}

function SubmissionFacts({ submission }: Readonly<{ submission: SubmissionDetail }>) {
  const facts = submission.facts;
  if (facts === null) {
    return (
      <p className="admin-hint">
        Repository facts have not been collected yet. The worker fills them during the automated
        check.
      </p>
    );
  }
  return (
    <div className="submission-facts">
      <p>{facts.description ?? "No repository description stored."}</p>
      <ul className="chip-row admin-chips" aria-label="Key repository facts">
        {facts.primaryLanguage !== null ? <li className="chip">{facts.primaryLanguage}</li> : null}
        {facts.licenseSpdx !== null ? <li className="chip">License: {facts.licenseSpdx}</li> : null}
        <li className="chip">{formatNumber(facts.stars)} stars</li>
        <li className="chip">{formatNumber(facts.forks)} forks</li>
        <li className="chip">{formatNumber(facts.openIssuesCount)} open issues</li>
        <li className="chip">default branch: {facts.defaultBranch}</li>
        {facts.isArchived ? <li className="chip">archived</li> : null}
        {facts.isFork ? <li className="chip">fork</li> : null}
        <li className="chip">README: {facts.readmePresent ? "present" : "missing"}</li>
      </ul>
      <dl className="admin-meta">
        <dt>Pushed</dt>
        <dd>{formatUtcDateTime(facts.pushedAt === null ? null : new Date(facts.pushedAt))}</dd>
        <dt>Created</dt>
        <dd>{formatUtcDateTime(new Date(facts.githubCreatedAt))}</dd>
        <dt>Facts fetched</dt>
        <dd>{formatUtcDateTime(new Date(facts.fetchedAt))}</dd>
        <dt>GitHub ID</dt>
        <dd className="mono">{facts.githubId}</dd>
      </dl>
      {facts.topics.length > 0 ? (
        <ul className="chip-row" aria-label="Topics">
          {facts.topics.map((topic) => (
            <li key={topic} className="chip chip-label">
              {topic}
            </li>
          ))}
        </ul>
      ) : null}
      {facts.readmeExcerpt !== null ? (
        <div className="admin-card-section">
          <h3>README excerpt</h3>
          <p className="submission-pitch">{facts.readmeExcerpt}</p>
        </div>
      ) : null}
    </div>
  );
}

export default async function AdminSubmissionDetailPage({
  params,
}: Readonly<{ params: Promise<{ id: string }> }>) {
  const access = await getReviewerActor();

  if (access.kind === "unauthenticated") {
    return (
      <DetailGate
        title="Recommendations"
        lede="Sign in with GitHub to review submitted repositories."
      >
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/admin/submissions" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </DetailGate>
    );
  }

  if (access.kind === "forbidden") {
    return (
      <DetailGate
        title="Recommendations"
        lede="Recommendations are limited to approved MUGEN reviewers and administrators."
        notice="This GitHub account does not have recommendation review access. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </DetailGate>
    );
  }

  const { id } = await params;
  if (!submissionIdSchema.safeParse(id).success) {
    notFound();
  }

  const submission = await getSubmissionForReview(getDb(), { submissionId: id });
  if (submission === null) {
    notFound();
  }

  const displayName = submission.projectName ?? submission.fullName;
  const autoRejectReason =
    submission.rejectReason !== null && submission.rejectReason !== submission.decisionMessage
      ? submission.rejectReason
      : null;

  return (
    <div className="shell admin-console">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">Recommendations</p>
          <h1>{displayName}</h1>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">
            Signed in as {access.actor.login} ({access.actor.role})
          </span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <AdminNav current="submissions" isAdmin={access.actor.role === "admin"} />

      <p className="admin-toolbar">
        <Link className="btn" href="/admin/submissions">
          ← Back to recommendations
        </Link>{" "}
        <a className="btn" href={submission.repoUrl} target="_blank" rel="noopener noreferrer">
          View on GitHub <span aria-hidden="true">↗</span>
        </a>
      </p>

      <article className="admin-card" aria-label={`Recommendation ${displayName}`}>
        <div className="admin-card-header">
          <h2>{displayName}</h2>
          <span className="claim-status-chip" data-submission-status={submission.status}>
            {SUBMISSION_STATUS_LABELS[submission.status]}
          </span>
        </div>

        <ul className="chip-row admin-chips" aria-label="Submission status">
          <li className="chip">check: {SUBMISSION_CHECK_LABELS[submission.checkState]}</li>
          <li className="chip">repository: {submission.fullName}</li>
          <li className="chip">submitter: {submission.submitterLogin}</li>
          <li className="chip">submitted: {formatUtcDateTime(submission.createdAt)}</li>
          {submission.submitterDeclaredMaintainer ? (
            <li className="chip">declared maintainer</li>
          ) : null}
          {submission.reviewedAt !== null ? (
            <li className="chip">reviewed: {formatUtcDateTime(submission.reviewedAt)}</li>
          ) : null}
        </ul>

        {submission.checkError !== null ? (
          <p className="form-field-error">Check failed: {submission.checkError}</p>
        ) : null}
        {autoRejectReason !== null ? (
          <p className="claim-reason">Auto-reject reason: {autoRejectReason}</p>
        ) : null}

        <section className="admin-card-section" aria-labelledby="submission-details-heading">
          <h3 id="submission-details-heading">Submitted details</h3>
          <dl className="admin-meta">
            <dt>Project name</dt>
            <dd>{submission.projectName ?? "Not provided"}</dd>
            <dt>GitHub link</dt>
            <dd>
              <a href={submission.repoUrl} target="_blank" rel="noopener noreferrer">
                {submission.repoUrl}
              </a>
            </dd>
            <dt>Submitter</dt>
            <dd className="mono">{submission.submitterLogin}</dd>
          </dl>
        </section>

        <section className="admin-card-section" aria-labelledby="submission-description-heading">
          <h3 id="submission-description-heading">Description</h3>
          <p className="submission-pitch">{submission.pitch}</p>
        </section>

        <section className="admin-card-section" aria-labelledby="submission-support-heading">
          <h3 id="submission-support-heading">What you want from MUGEN</h3>
          <p className="submission-pitch">
            {submission.wantedSupport ?? "Not provided (legacy submission)."}
          </p>
        </section>

        <section className="admin-card-section" aria-labelledby="submission-facts-heading">
          <h3 id="submission-facts-heading">Stored repository facts</h3>
          <SubmissionFacts submission={submission} />
        </section>

        <section className="admin-card-section" aria-labelledby="submission-gates-heading">
          <h3 id="submission-gates-heading">Automated repository signals (advisory)</h3>
          <GateList gates={submission.gates} />
          {submission.checkedAt !== null ? (
            <p className="admin-hint">Checked at {formatUtcDateTime(submission.checkedAt)}.</p>
          ) : null}
        </section>

        {submission.status !== "pending" ? (
          <section className="admin-card-section" aria-labelledby="submission-decision-heading">
            <h3 id="submission-decision-heading">Recorded decision</h3>
            <dl className="admin-meta">
              <dt>Decision</dt>
              <dd>{SUBMISSION_STATUS_LABELS[submission.status]}</dd>
              {submission.reviewedAt !== null ? (
                <>
                  <dt>Decided</dt>
                  <dd>{formatUtcDateTime(submission.reviewedAt)}</dd>
                </>
              ) : null}
              {submission.decisionMessage !== null ? (
                <>
                  <dt>Decision message</dt>
                  <dd>{submission.decisionMessage}</dd>
                </>
              ) : null}
              {autoRejectReason !== null ? (
                <>
                  <dt>Auto-reject reason</dt>
                  <dd>{autoRejectReason}</dd>
                </>
              ) : null}
              {submission.curatedSummary !== null ? (
                <>
                  <dt>Curated summary</dt>
                  <dd>{submission.curatedSummary}</dd>
                </>
              ) : null}
              {submission.difficultyHint !== null ? (
                <>
                  <dt>Manual difficulty hint</dt>
                  <dd>
                    {submission.difficultyHint} for first{" "}
                    {submission.difficultyHintIssueCount ?? "default"} issues
                  </dd>
                </>
              ) : null}
            </dl>
          </section>
        ) : (
          <AdminSubmissionReviewActions
            submissionId={submission.id}
            fullName={displayName}
            checkState={submission.checkState}
            initialSummary={submission.curatedSummary ?? ""}
            initialDifficulty={submission.difficultyHint}
            initialIssueCount={submission.difficultyHintIssueCount}
          />
        )}
      </article>
    </div>
  );
}
