import { DEFAULT_MONTHLY_REPO_CAP_POINTS } from "@osquest/core";
import {
  getUserTotals,
  InvalidCursorError,
  listUserPointHistory,
  type Page,
  type PointHistoryEntry,
} from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { z } from "zod";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { Pagination } from "@/components/Pagination";
import { getClaimActor } from "@/lib/claim-auth";
import { isAllowedGitHubPullRequestUrl } from "@/lib/claims";
import { getDb } from "@/lib/db";
import type { SearchParamsInput } from "@/lib/filters";
import { formatDate } from "@/lib/format";
import {
  formatPoints,
  formatSignedPoints,
  ledgerReasonLabel,
  POINT_HISTORY_PAGE_SIZE,
} from "@/lib/gamification";
import { pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Points history"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const pointsParamsSchema = z.object({
  cursor: z.string().trim().min(1).max(4096).optional().catch(undefined),
});

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  return Array.isArray(value) ? value[0] : value;
}

function parsePointsCursor(input: SearchParamsInput): string | undefined {
  const record: Record<string, string> = {};
  const cursor = firstValue(input, "cursor");
  if (cursor !== undefined) record.cursor = cursor;
  return pointsParamsSchema.parse(record).cursor;
}

function PointsGate({
  lede,
  notice,
  children,
}: Readonly<{ lede: string; notice?: string; children: ReactNode }>) {
  return (
    <div className="shell admin-gate">
      <p className="eyebrow">Points</p>
      <h1>Points history</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

interface HistoryLoadResult {
  readonly page: Page<PointHistoryEntry>;
  readonly invalidCursor: boolean;
}

async function loadPointHistory(
  userId: string,
  cursor: string | undefined,
): Promise<HistoryLoadResult> {
  const db = getDb();
  const baseInput = { userId, limit: POINT_HISTORY_PAGE_SIZE };
  try {
    return {
      page: await listUserPointHistory(db, {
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
    return { page: await listUserPointHistory(db, baseInput), invalidCursor: true };
  }
}

function PullRequestReference({ entry }: Readonly<{ entry: PointHistoryEntry }>) {
  const repoLabel = entry.repoFullName ?? "Pull request";
  const label = entry.prNumber !== null ? `${repoLabel} #${entry.prNumber}` : repoLabel;
  if (!isAllowedGitHubPullRequestUrl(entry.prUrl)) {
    return <span>{label}</span>;
  }
  return (
    <a href={entry.prUrl} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}

export default async function PointsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const access = await getClaimActor();

  if (access.kind === "unauthenticated") {
    return (
      <PointsGate lede="Sign in with GitHub to see every ledger entry behind your points.">
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/points" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </PointsGate>
    );
  }

  if (access.kind === "banned") {
    return (
      <PointsGate
        lede="Points history is unavailable for this account."
        notice="This account cannot view points history. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </PointsGate>
    );
  }

  const cursor = parsePointsCursor(await searchParams);
  const userId = access.actor.id;
  const [totals, history] = await Promise.all([
    getUserTotals(getDb(), { userId }),
    loadPointHistory(userId, cursor),
  ]);
  const capPoints = formatPoints(DEFAULT_MONTHLY_REPO_CAP_POINTS);

  return (
    <div className="shell points-page">
      <header className="page-heading">
        <p className="eyebrow">Points</p>
        <h1>Points history</h1>
        <p className="lede">
          Every point event in your append-only ledger, including negative reversals, so your totals
          are fully explainable.
        </p>
      </header>

      <dl className="facts-grid points-totals">
        <div>
          <dt>All-time points</dt>
          <dd className="mono">{formatPoints(totals.allTimePoints)}</dd>
        </div>
        <div>
          <dt>This month</dt>
          <dd className="mono">{formatPoints(totals.monthPoints)}</dd>
        </div>
        <div>
          <dt>Ledger entries</dt>
          <dd className="mono">{formatPoints(totals.eventCount)}</dd>
        </div>
      </dl>

      <div className="notice cap-notice" role="note">
        <strong>Monthly per-repository cap:</strong> each repository can contribute at most{" "}
        {capPoints} points to your account per UTC calendar month. Additional merged PRs in the same
        repository that month earn nothing extra until the cap resets. Reversed awards stay in this
        ledger as negative rows.
      </div>

      {history.invalidCursor ? (
        <div className="notice" role="status">
          That history page link was no longer valid, so we started from your latest entries.
        </div>
      ) : null}

      <section className="profile-section" aria-labelledby="points-ledger-heading">
        <h2 id="points-ledger-heading">Ledger entries</h2>
        {history.page.items.length === 0 ? (
          <p className="empty-state">
            No point events yet. Merged pull requests that close claimed issues appear here.
          </p>
        ) : (
          <ol className="points-history">
            {history.page.items.map((entry) => (
              <li key={entry.eventId} className="point-event" data-reason={entry.reason}>
                <div className="point-event-main">
                  <span
                    className={
                      entry.points < 0
                        ? "point-delta mono points-negative"
                        : "point-delta mono points-positive"
                    }
                  >
                    {formatSignedPoints(entry.points)} pts
                  </span>
                  <span className="point-reason">{ledgerReasonLabel(entry.reason)}</span>
                </div>
                <div className="point-event-meta">
                  <PullRequestReference entry={entry} />
                  <time dateTime={entry.createdAt}>{formatDate(entry.createdAt)}</time>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <Pagination path="/points" params={{}} nextCursor={history.page.nextCursor} />

      <p className="leaderboard-footnote">
        Want to know how each award is calculated? Read{" "}
        <Link href="/how-points-work">How points work</Link> or adjust your{" "}
        <Link href="/settings/profile">profile settings</Link>.
      </p>
    </div>
  );
}
