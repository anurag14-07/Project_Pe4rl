import {
  getLatestDiscoveryRequest,
  InvalidCursorError,
  listRepoReviewAudit,
  listReviewQueue,
  type Page,
  type RepoReviewAuditEntry,
  type RepoReviewRecord,
  type RepoReviewState,
} from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { z } from "zod";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { AdminFindRepos } from "@/components/AdminFindRepos";
import { AdminNav } from "@/components/AdminNav";
import { AdminReviewActions } from "@/components/AdminReviewActions";
import { Pagination } from "@/components/Pagination";
import { getAdminActor } from "@/lib/admin-auth";
import { toAdminDiscoveryRequestSummary } from "@/lib/admin-discovery";
import { getDb } from "@/lib/db";
import type { SearchParamsInput } from "@/lib/filters";
import { formatNumber } from "@/lib/format";
import { pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Admin review"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const QUEUE_LIMIT = 50;
const AUDIT_LIMIT = 50;
const MAX_EVIDENCE_ENTRIES = 24;
const MAX_TEXT_LENGTH = 300;

const adminParamsSchema = z.object({
  state: z.enum(["pending", "approved", "dismissed"]).catch("pending").default("pending"),
  cursor: z.string().trim().min(1).max(4096).optional().catch(undefined),
});

type AdminParams = z.infer<typeof adminParamsSchema>;
type ReviewState = RepoReviewState;

const TABS: readonly {
  readonly state: ReviewState;
  readonly label: string;
  readonly href: string;
}[] = [
  { state: "pending", label: "Pending", href: "/admin/review" },
  { state: "approved", label: "Approved", href: "/admin/review?state=approved" },
  { state: "dismissed", label: "Dismissed", href: "/admin/review?state=dismissed" },
];

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  return Array.isArray(value) ? value[0] : value;
}

function parseAdminParams(input: SearchParamsInput): AdminParams {
  const record: Record<string, string> = {};
  for (const key of Object.keys(input)) {
    const value = firstValue(input, key);
    if (value !== undefined) record[key] = value;
  }
  return adminParamsSchema.parse(record);
}

/** Server-side UTC formatting (deterministic; admin views are not localized). */
function formatDateTime(value: Date | null): string {
  if (value === null) return "—";
  const formatted = new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(value);
  return `${formatted} UTC`;
}

function truncate(text: string, max: number = MAX_TEXT_LENGTH): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Renders arbitrary discovery evidence values as bounded plain text. */
function formatEvidenceValue(value: unknown): string {
  if (typeof value === "string") return truncate(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return String(value);
  }
  try {
    return truncate(JSON.stringify(value) ?? String(value));
  } catch {
    return "[unserializable]";
  }
}

function metaString(meta: Record<string, unknown>, key: string): string | null {
  const value = meta[key];
  return typeof value === "string" ? truncate(value) : null;
}

interface ReviewStateCounts {
  readonly pending: number;
  readonly approved: number;
  readonly dismissed: number;
}

/** Counts the latest discovery batch by current review state for the admin summary. */
function countReviewStates(
  items: readonly { readonly repo: { readonly reviewState: ReviewState } }[],
): ReviewStateCounts {
  const counts = { pending: 0, approved: 0, dismissed: 0 };
  for (const item of items) counts[item.repo.reviewState] += 1;
  return counts;
}

interface QueueLoadResult {
  readonly page: Page<RepoReviewRecord>;
  readonly invalidCursor: boolean;
}

async function loadQueue(
  reviewState: ReviewState,
  cursor: string | undefined,
  excludeDiscoveryRequestId: string | undefined,
): Promise<QueueLoadResult> {
  const db = getDb();
  const filters = {
    reviewState,
    limit: QUEUE_LIMIT,
    ...(excludeDiscoveryRequestId !== undefined ? { excludeDiscoveryRequestId } : {}),
  };
  try {
    return {
      page: await listReviewQueue(db, {
        ...filters,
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
      page: await listReviewQueue(db, filters),
      invalidCursor: true,
    };
  }
}

function AdminGate({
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

function ReviewCard({ repo }: Readonly<{ repo: RepoReviewRecord }>) {
  const evidenceEntries = Object.entries(repo.discoveryEvidence);
  const shownEvidence = evidenceEntries.slice(0, MAX_EVIDENCE_ENTRIES);
  const hiddenEvidenceCount = evidenceEntries.length - shownEvidence.length;
  const summary = repo.summary ?? repo.description ?? "No description was submitted.";
  const githubUrl = `https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(
    repo.name,
  )}`;
  const hasReviewMetadata =
    repo.approvedAt !== null ||
    repo.reviewedAt !== null ||
    repo.reviewReason !== null ||
    repo.reviewDeferredUntil !== null;

  return (
    <article className="admin-card" aria-labelledby={`repo-${repo.id}`}>
      <div className="admin-card-header">
        <h2 id={`repo-${repo.id}`}>{repo.fullName}</h2>
        <a href={githubUrl} target="_blank" rel="noopener noreferrer">
          View on GitHub <span aria-hidden="true">↗</span>
        </a>
      </div>

      <p>{summary}</p>

      {repo.topics.length > 0 ? (
        <ul className="chip-row" aria-label="Topics">
          {repo.topics.map((topic) => (
            <li key={topic} className="chip chip-label">
              {topic}
            </li>
          ))}
        </ul>
      ) : null}

      <ul className="chip-row admin-chips" aria-label="Publication and review status">
        <li className="chip">status: {repo.status}</li>
        <li className="chip">review: {repo.reviewState}</li>
        <li className="chip">gate: {repo.qualityGateStatus}</li>
        {repo.isArchived ? <li className="chip">archived</li> : null}
        {repo.isFork ? <li className="chip">fork</li> : null}
      </ul>

      <ul className="card-meta mono admin-facts" aria-label="Repository facts">
        {repo.primaryLanguage !== null ? <li>{repo.primaryLanguage}</li> : null}
        <li>{formatNumber(repo.stars)} stars</li>
        <li>{formatNumber(repo.forks)} forks</li>
        <li>{formatNumber(repo.openIssuesCount)} open issues</li>
        {repo.licenseSpdx !== null ? <li className="badge-license">{repo.licenseSpdx}</li> : null}
        <li>created {formatDateTime(repo.githubCreatedAt)}</li>
        <li>pushed {formatDateTime(repo.pushedAt)}</li>
      </ul>

      {hasReviewMetadata ? (
        <dl className="admin-meta">
          {repo.approvedAt !== null ? (
            <>
              <dt>Approved</dt>
              <dd>{formatDateTime(repo.approvedAt)}</dd>
            </>
          ) : null}
          {repo.reviewedAt !== null ? (
            <>
              <dt>Last reviewed</dt>
              <dd>{formatDateTime(repo.reviewedAt)}</dd>
            </>
          ) : null}
          {repo.reviewDeferredUntil !== null ? (
            <>
              <dt>Deferred until</dt>
              <dd>{formatDateTime(repo.reviewDeferredUntil)}</dd>
            </>
          ) : null}
          {repo.reviewReason !== null ? (
            <>
              <dt>Reason</dt>
              <dd>{truncate(repo.reviewReason, 1000)}</dd>
            </>
          ) : null}
        </dl>
      ) : null}

      <section className="admin-card-section" aria-label="Discovery evidence">
        <h3>Discovery evidence</h3>
        {shownEvidence.length === 0 ? (
          <p className="admin-hint">No discovery evidence recorded.</p>
        ) : (
          <>
            <dl className="admin-evidence">
              {shownEvidence.map(([key, value]) => (
                <div key={key} className="admin-evidence-item">
                  <dt>{key}</dt>
                  <dd>{formatEvidenceValue(value)}</dd>
                </div>
              ))}
            </dl>
            {hiddenEvidenceCount > 0 ? (
              <p className="admin-hint">…and {hiddenEvidenceCount} more evidence field(s).</p>
            ) : null}
          </>
        )}
      </section>

      <AdminReviewActions
        repoId={repo.id}
        repoName={repo.fullName}
        reviewState={repo.reviewState}
        status={repo.status}
      />
    </article>
  );
}

function AuditTable({ entries }: Readonly<{ entries: readonly RepoReviewAuditEntry[] }>) {
  if (entries.length === 0) {
    return <p className="empty-state">No review actions recorded yet.</p>;
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-audit">
        <caption>Most recent {entries.length} repository review actions (UTC).</caption>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Action</th>
            <th scope="col">Repository</th>
            <th scope="col">Decision</th>
            <th scope="col">Reason</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id}>
              <td className="mono">{formatDateTime(entry.createdAt)}</td>
              <td className="mono">{entry.action}</td>
              <td>{metaString(entry.meta, "fullName") ?? "—"}</td>
              <td>{metaString(entry.meta, "decision") ?? "—"}</td>
              <td>{metaString(entry.meta, "reason") ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function AdminPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const access = await getAdminActor();

  if (access.kind === "unauthenticated") {
    return (
      <AdminGate title="Admin review" lede="Sign in with GitHub to review submitted repositories.">
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/admin/review" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </AdminGate>
    );
  }

  if (access.kind === "forbidden") {
    return (
      <AdminGate
        title="Admin review"
        lede="Admin review is limited to approved MUGEN administrators."
        notice="This GitHub account does not have admin review access. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </AdminGate>
    );
  }

  const params = parseAdminParams(await searchParams);
  const db = getDb();
  const [audit, discovery] = await Promise.all([
    listRepoReviewAudit(db, { limit: AUDIT_LIMIT }),
    getLatestDiscoveryRequest(db),
  ]);
  // The latest search batch renders once in the Find repos section; keep its
  // rows out of the pending queue below so all candidates are not duplicated.
  const pendingDiscoveryExcluded =
    params.state === "pending" && discovery !== null && discovery.items.length > 0;
  const queue = await loadQueue(
    params.state,
    params.cursor,
    pendingDiscoveryExcluded ? discovery.request.id : undefined,
  );
  const discoveryCounts = discovery === null ? null : countReviewStates(discovery.items);

  return (
    <div className="shell admin-console">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Repository review</h1>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">Signed in as {access.actor.login}</span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <AdminNav current="review" isAdmin />

      <p className="lede">
        Approve candidates to list and ingest them, dismiss submissions with a reason, or defer for
        a later review. Every decision is recorded in the audit trail.
      </p>

      <section className="admin-discovery" aria-labelledby="admin-discovery-heading">
        <div className="admin-discovery-head">
          <div>
            <h2 id="admin-discovery-heading">Find repos</h2>
            <p className="admin-hint">
              Ask the worker to search GitHub with the standard good-first-issue queries and quality
              gates. Up to 50 new candidates appear below for review.
            </p>
          </div>
          <AdminFindRepos
            initialRequest={
              discovery === null ? null : toAdminDiscoveryRequestSummary(discovery.request)
            }
          />
        </div>
        {discovery !== null && discovery.items.length > 0 && discoveryCounts !== null ? (
          <>
            <p className="admin-discovery-count">
              {`Showing all ${discovery.items.length} ${
                discovery.items.length === 1 ? "candidate" : "candidates"
              } from the latest search — ${discoveryCounts.pending} pending · ${
                discoveryCounts.approved
              } approved · ${discoveryCounts.dismissed} dismissed.`}
            </p>
            <p className="admin-hint">
              Approve or dismiss candidates here. Decided candidates stay in this list with their
              updated review state.
            </p>
            <ul className="admin-list admin-discovery-results" aria-label="Discovered repositories">
              {discovery.items.map((item) => (
                <li key={item.repo.id}>
                  <ReviewCard repo={item.repo} />
                </li>
              ))}
            </ul>
          </>
        ) : discovery !== null && discovery.request.status === "completed" ? (
          <p className="admin-hint">
            No new repositories passed the quality gates and existing checks.
          </p>
        ) : null}
      </section>

      <nav className="admin-tabs" aria-label="Review state">
        {TABS.map((tab) => (
          <Link
            key={tab.state}
            href={tab.href}
            className="admin-tab"
            aria-current={params.state === tab.state ? "page" : undefined}
          >
            {tab.label}
          </Link>
        ))}
      </nav>

      {queue.invalidCursor ? (
        <p className="notice" role="status">
          That page link was invalid, so the first page of this queue is shown.
        </p>
      ) : null}

      {queue.page.items.length === 0 ? (
        <div className="empty-state">
          <h2>
            {pendingDiscoveryExcluded ? "No other pending repositories" : "Nothing in this queue"}
          </h2>
          <p>
            {params.state === "pending"
              ? pendingDiscoveryExcluded
                ? "The latest search candidates are listed in Find repos above. No other repositories are waiting for review."
                : "No repositories are waiting for review."
              : params.state === "approved"
                ? "No approved repositories yet."
                : "No repositories have been dismissed."}
          </p>
        </div>
      ) : (
        <>
          <ul className="admin-list">
            {queue.page.items.map((repo) => (
              <li key={repo.id}>
                <ReviewCard repo={repo} />
              </li>
            ))}
          </ul>
          <Pagination
            path="/admin/review"
            params={{ state: params.state === "pending" ? undefined : params.state }}
            nextCursor={queue.page.nextCursor}
          />
        </>
      )}

      <section aria-labelledby="admin-audit-heading">
        <h2 id="admin-audit-heading">Recent review audit</h2>
        <AuditTable entries={audit.items} />
      </section>
    </div>
  );
}
