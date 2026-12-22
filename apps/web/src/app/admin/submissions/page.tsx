import {
  getSubmissionCounts,
  InvalidCursorError,
  listSubmissionQueue,
  type Page,
  type SubmissionCounts,
  type SubmissionDetail,
  type SubmissionQueueFilter,
} from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { z } from "zod";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { AdminNav } from "@/components/AdminNav";
import { Pagination } from "@/components/Pagination";
import { getDb } from "@/lib/db";
import type { SearchParamsInput } from "@/lib/filters";
import { getReviewerActor } from "@/lib/reviewer-auth";
import { pageTitle } from "@/lib/site";
import {
  formatUtcDateTime,
  SUBMISSION_CHECK_LABELS,
  SUBMISSION_STATUS_LABELS,
  submissionStatusSummary,
  truncateText,
} from "@/lib/submission-display";

export const metadata: Metadata = {
  title: pageTitle("Recommendations"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const QUEUE_LIMIT = 50;

const queueParamsSchema = z.object({
  status: z.enum(["pending", "approved", "rejected"]).catch("pending").default("pending"),
  cursor: z.string().trim().min(1).max(4096).optional().catch(undefined),
});

type QueueParams = z.infer<typeof queueParamsSchema>;

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  return Array.isArray(value) ? value[0] : value;
}

function parseQueueParams(input: SearchParamsInput): QueueParams {
  const record: Record<string, string> = {};
  for (const key of ["status", "cursor"]) {
    const value = firstValue(input, key);
    if (value !== undefined) record[key] = value;
  }
  return queueParamsSchema.parse(record);
}

interface QueueLoadResult {
  readonly page: Page<SubmissionDetail>;
  readonly invalidCursor: boolean;
}

async function loadQueue(
  status: SubmissionQueueFilter,
  cursor: string | undefined,
): Promise<QueueLoadResult> {
  const db = getDb();
  try {
    return {
      page: await listSubmissionQueue(db, {
        status,
        limit: QUEUE_LIMIT,
        ...(cursor !== undefined ? { cursor } : {}),
      }),
      invalidCursor: false,
    };
  } catch (error) {
    const isInvalidCursor =
      error instanceof InvalidCursorError ||
      (error instanceof Error && error.name === "InvalidCursorError");
    if (!isInvalidCursor) throw error;
    return {
      page: await listSubmissionQueue(db, { status, limit: QUEUE_LIMIT }),
      invalidCursor: true,
    };
  }
}

function AdminSubmissionGate({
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
      <p className="eyebrow">Admin</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

function QueueCard({ submission }: Readonly<{ submission: SubmissionDetail }>) {
  const failedGates = submission.gates.filter((gate) => !gate.passed);
  const passedGates = submission.gates.length - failedGates.length;
  const displayName = submission.projectName ?? submission.fullName;
  return (
    <article className="admin-card" aria-labelledby={`submission-${submission.id}`}>
      <div className="admin-card-header">
        <h2 id={`submission-${submission.id}`}>
          <Link href={`/admin/submissions/${submission.id}`} className="admin-card-title-link">
            {displayName}
          </Link>
        </h2>
        <Link className="btn btn-small" href={`/admin/submissions/${submission.id}`}>
          {submission.status === "pending" ? "Review recommendation" : "View details"}
        </Link>
      </div>

      <p className="admin-hint mono">
        {submission.fullName} ·{" "}
        <a href={submission.repoUrl} target="_blank" rel="noopener noreferrer">
          View on GitHub <span aria-hidden="true">↗</span>
        </a>
      </p>

      <p className="submission-summary">{submissionStatusSummary(submission)}</p>

      <ul className="chip-row admin-chips" aria-label="Submission status">
        <li className="chip">status: {SUBMISSION_STATUS_LABELS[submission.status]}</li>
        <li className="chip">check: {SUBMISSION_CHECK_LABELS[submission.checkState]}</li>
        <li className="chip">by: {submission.submitterLogin}</li>
        <li className="chip">submitted: {formatUtcDateTime(submission.createdAt)}</li>
        {submission.gates.length > 0 ? (
          <li className="chip">
            signals: {passedGates}/{submission.gates.length} passed
          </li>
        ) : null}
        {submission.submitterDeclaredMaintainer ? (
          <li className="chip">declared maintainer</li>
        ) : null}
      </ul>

      {failedGates.length > 0 ? (
        <p className="claim-reason">
          Advisory signals: {failedGates.map((gate) => gate.gate).join(", ")} — review before
          deciding.
        </p>
      ) : null}

      {submission.wantedSupport !== null ? (
        <section className="admin-card-section" aria-label="What you want from MUGEN">
          <h3>What you want from MUGEN</h3>
          <p className="submission-pitch">{truncateText(submission.wantedSupport, 240)}</p>
        </section>
      ) : null}

      <section className="admin-card-section" aria-label="Description">
        <h3>Description</h3>
        <p className="submission-pitch">{truncateText(submission.pitch, 320)}</p>
      </section>
    </article>
  );
}

function buildTabs(counts: SubmissionCounts): readonly {
  readonly status: SubmissionQueueFilter;
  readonly label: string;
  readonly href: string;
  readonly count: number;
}[] {
  return [
    { status: "pending", label: "Pending", href: "/admin/submissions", count: counts.pending },
    {
      status: "approved",
      label: "Approved",
      href: "/admin/submissions?status=approved",
      count: counts.approved,
    },
    {
      status: "rejected",
      label: "Rejected",
      href: "/admin/submissions?status=rejected",
      count: counts.rejected,
    },
  ];
}

export default async function AdminSubmissionsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const access = await getReviewerActor();

  if (access.kind === "unauthenticated") {
    return (
      <AdminSubmissionGate
        title="Recommendations"
        lede="Sign in with GitHub to review submitted repositories."
      >
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/admin/submissions" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </AdminSubmissionGate>
    );
  }

  if (access.kind === "forbidden") {
    return (
      <AdminSubmissionGate
        title="Recommendations"
        lede="Recommendations are limited to approved MUGEN reviewers and administrators."
        notice="This GitHub account does not have recommendation review access. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </AdminSubmissionGate>
    );
  }

  const params = parseQueueParams(await searchParams);
  const db = getDb();
  const [queue, counts] = await Promise.all([
    loadQueue(params.status, params.cursor),
    getSubmissionCounts(db),
  ]);
  const tabs = buildTabs(counts);

  return (
    <div className="shell admin-console">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Recommendations</h1>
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

      <p className="lede">
        Oldest recommendations appear first. Every submission is checked automatically before it
        reaches this queue. Advisory repository signals warn you, but every decision needs a message
        that reaches the owner&apos;s in-app inbox.
      </p>

      <nav className="admin-tabs" aria-label="Submission status">
        {tabs.map((tab) => (
          <Link
            key={tab.status}
            href={tab.href}
            className="admin-tab"
            aria-current={params.status === tab.status ? "page" : undefined}
          >
            {tab.label} <span className="admin-tab-count">{tab.count}</span>
          </Link>
        ))}
      </nav>

      {counts.autoRejected > 0 ? (
        <p className="admin-hint">
          {counts.autoRejected} of {counts.rejected} rejected submissions were auto-rejected by the
          automated repository check.
        </p>
      ) : null}

      {queue.invalidCursor ? (
        <p className="notice" role="status">
          That page link was invalid, so the first page of this queue is shown.
        </p>
      ) : null}

      {queue.page.items.length === 0 ? (
        <div className="empty-state">
          <h2>Nothing in this queue</h2>
          <p>
            {params.status === "pending"
              ? "No recommendations are waiting for review."
              : params.status === "approved"
                ? "No recommendations have been selected yet."
                : "No recommendations have been rejected yet."}
          </p>
        </div>
      ) : (
        <>
          <ul className="admin-list">
            {queue.page.items.map((submission) => (
              <li key={submission.id}>
                <QueueCard submission={submission} />
              </li>
            ))}
          </ul>
          <Pagination
            path="/admin/submissions"
            params={{ status: params.status === "pending" ? undefined : params.status }}
            nextCursor={queue.page.nextCursor}
          />
        </>
      )}
    </div>
  );
}
