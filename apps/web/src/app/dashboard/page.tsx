import {
  type ClaimStatus,
  getUserTotals,
  InvalidCursorError,
  listUserClaims,
  type Page,
  type UserClaimListItem,
} from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { z } from "zod";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { AbandonClaimButton } from "@/components/AbandonClaimButton";
import { Pagination } from "@/components/Pagination";
import { getClaimActor } from "@/lib/claim-auth";
import {
  claimErrorMessage,
  isAllowedGitHubPullRequestUrl,
  parseClaimErrorCode,
} from "@/lib/claims";
import { getDb } from "@/lib/db";
import type { SearchParamsInput } from "@/lib/filters";
import { formatDate, relativeTime } from "@/lib/format";
import { pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Dashboard"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const CLAIMS_PAGE_SIZE = 20;

const STATUS_VALUES = ["active", "merged", "abandoned", "expired", "rejected"] as const;

const dashboardParamsSchema = z.object({
  status: z.enum(STATUS_VALUES).optional().catch(undefined),
  cursor: z.string().trim().min(1).max(4096).optional().catch(undefined),
  claim_error: z.string().trim().max(64).optional().catch(undefined),
});

interface DashboardParams {
  readonly status?: ClaimStatus;
  readonly cursor?: string;
  readonly claimError?: string;
}

const STATUS_LABELS: Readonly<Record<ClaimStatus, string>> = {
  active: "Active",
  merged: "Merged",
  abandoned: "Abandoned",
  expired: "Expired",
  rejected: "Rejected",
};

const TABS: readonly {
  readonly status?: ClaimStatus;
  readonly label: string;
  readonly href: string;
}[] = [
  { label: "All", href: "/dashboard" },
  { status: "active", label: "Active", href: "/dashboard?status=active" },
  { status: "merged", label: "Merged", href: "/dashboard?status=merged" },
  { status: "expired", label: "Expired", href: "/dashboard?status=expired" },
  { status: "rejected", label: "Rejected", href: "/dashboard?status=rejected" },
  { status: "abandoned", label: "Abandoned", href: "/dashboard?status=abandoned" },
];

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  return Array.isArray(value) ? value[0] : value;
}

function parseDashboardParams(input: SearchParamsInput): DashboardParams {
  const record: Record<string, string> = {};
  for (const key of Object.keys(input)) {
    const value = firstValue(input, key);
    if (value !== undefined) record[key] = value;
  }
  const parsed = dashboardParamsSchema.parse(record);
  return {
    ...(parsed.status !== undefined ? { status: parsed.status } : {}),
    ...(parsed.cursor !== undefined ? { cursor: parsed.cursor } : {}),
    ...(parsed.claim_error !== undefined ? { claimError: parsed.claim_error } : {}),
  };
}

/** Deterministic UTC timestamp for the claims list. */
function formatDateTime(value: Date): string {
  const formatted = new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(value);
  return `${formatted} UTC`;
}

function formatPoints(value: string): string {
  try {
    const parsed = BigInt(value);
    return new Intl.NumberFormat("en").format(parsed);
  } catch {
    return value;
  }
}

function statusReasonLabel(reason: string | null): string | null {
  if (reason === null || reason.length === 0) return null;
  if (reason === "stale_no_linked_pr") return "Expired after 30 days without a linked PR.";
  if (reason === "merged_by_unknown") return "The closing PR's merger could not be verified.";
  return `Status reason: ${reason}`;
}

interface ClaimsLoadResult {
  readonly page: Page<UserClaimListItem>;
  readonly invalidCursor: boolean;
}

async function loadClaims(
  userId: string,
  status: ClaimStatus | undefined,
  cursor: string | undefined,
): Promise<ClaimsLoadResult> {
  const db = getDb();
  const baseInput = {
    userId,
    limit: CLAIMS_PAGE_SIZE,
    ...(status !== undefined ? { status } : {}),
  };
  try {
    return {
      page: await listUserClaims(db, {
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
    return { page: await listUserClaims(db, baseInput), invalidCursor: true };
  }
}

function DashboardGate({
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
      <p className="eyebrow">Dashboard</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

function ClaimCard({ claim }: Readonly<{ claim: UserClaimListItem }>) {
  const statusLabel = STATUS_LABELS[claim.status];
  const reasonLabel = statusReasonLabel(claim.statusReason);
  const hasPrLink =
    claim.resolvedPrUrl !== null &&
    claim.resolvedPrNumber !== null &&
    isAllowedGitHubPullRequestUrl(claim.resolvedPrUrl);
  const headingId = `claim-${claim.id}-heading`;

  return (
    <article className="claim-card" aria-labelledby={headingId}>
      <div className="claim-card-header">
        <h2 id={headingId}>
          <a href={claim.issueUrl} target="_blank" rel="noopener noreferrer">
            {claim.repoFullName} #{claim.issueNumber}: {claim.issueTitle}
            <span aria-hidden="true"> ↗</span>
          </a>
        </h2>
        <span className="claim-status-chip" data-status={claim.status}>
          {statusLabel}
        </span>
      </div>

      <ul className="chip-row claim-chips" aria-label="Frozen claim values">
        <li className="chip">
          Rating {claim.ratingAtClaim} · {claim.pointsAtClaim} EXP (frozen at claim)
        </li>
        {claim.difficultyAtClaim !== null ? (
          <li className="chip">Difficulty: {claim.difficultyAtClaim}</li>
        ) : null}
        <li className="chip">Issue {claim.issueState}</li>
      </ul>

      <ul className="card-meta mono claim-meta" aria-label="Claim details">
        <li>Claimed {formatDate(claim.claimedAt)}</li>
        <li title={formatDateTime(claim.claimedAt)}>{relativeTime(claim.claimedAt)}</li>
        {claim.resolvedPrNumber !== null ? (
          <li>
            {hasPrLink && claim.resolvedPrUrl !== null ? (
              <a href={claim.resolvedPrUrl} target="_blank" rel="noopener noreferrer">
                PR #{claim.resolvedPrNumber} <span aria-hidden="true">↗</span>
              </a>
            ) : (
              <>PR #{claim.resolvedPrNumber}</>
            )}
          </li>
        ) : null}
      </ul>

      {reasonLabel !== null ? <p className="claim-reason">{reasonLabel}</p> : null}

      {claim.status === "active" ? (
        <AbandonClaimButton issueId={claim.issueId} claimId={claim.id} />
      ) : null}
    </article>
  );
}

export default async function DashboardPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const access = await getClaimActor();

  if (access.kind === "unauthenticated") {
    return (
      <DashboardGate
        title="Dashboard"
        lede="Sign in with GitHub to see the issues you are working on and the EXP you have earned."
      >
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/dashboard" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </DashboardGate>
    );
  }

  if (access.kind === "banned") {
    return (
      <DashboardGate
        title="Dashboard"
        lede="Claims are unavailable for this account."
        notice="This account cannot claim issues. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </DashboardGate>
    );
  }

  const params = parseDashboardParams(await searchParams);
  const userId = access.actor.id;
  const [claims, totals] = await Promise.all([
    loadClaims(userId, params.status, params.cursor),
    getUserTotals(getDb(), { userId }),
  ]);
  const errorCode = parseClaimErrorCode(params.claimError);
  const allTimePoints = formatPoints(totals.allTimePoints);
  const monthPoints = formatPoints(totals.monthPoints);

  return (
    <div className="shell">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">Dashboard</p>
          <h1>Dashboard</h1>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">Signed in as {access.actor.login}</span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <p className="lede">
        Track the issues you are working on. Active claims expire after 30 days without a merged PR
        (at most 5 active at once). EXP totals are summed straight from the append-only ledger.
      </p>

      <dl className="facts-grid" aria-label="EXP summary">
        <div>
          <dt>All-time EXP</dt>
          <dd>{allTimePoints}</dd>
        </div>
        <div>
          <dt>This month (UTC)</dt>
          <dd>{monthPoints}</dd>
        </div>
        <div>
          <dt>Ledger events</dt>
          <dd>{formatPoints(totals.eventCount)}</dd>
        </div>
      </dl>

      {errorCode !== null ? (
        <p className="notice" role="status">
          {claimErrorMessage(errorCode)}
        </p>
      ) : null}

      <nav className="admin-tabs" aria-label="Claim status">
        {TABS.map((tab) => (
          <Link
            key={tab.label}
            href={tab.href}
            className="admin-tab"
            aria-current={params.status === tab.status ? "page" : undefined}
          >
            {tab.label}
          </Link>
        ))}
      </nav>

      {claims.invalidCursor ? (
        <p className="notice" role="status">
          That page link was invalid, so the first page of your claims is shown.
        </p>
      ) : null}

      {claims.page.items.length === 0 ? (
        <div className="empty-state">
          <h2>No claims here yet</h2>
          <p>
            {params.status === undefined
              ? "Browse open issues and choose “Work on this” to start your first claim."
              : `You have no ${STATUS_LABELS[params.status].toLowerCase()} claims.`}
          </p>
          <Link className="btn" href="/issues">
            Browse issues
          </Link>
        </div>
      ) : (
        <>
          <ul className="claims-list">
            {claims.page.items.map((claim) => (
              <li key={claim.id}>
                <ClaimCard claim={claim} />
              </li>
            ))}
          </ul>
          <Pagination
            path="/dashboard"
            params={{ status: params.status }}
            nextCursor={claims.page.nextCursor}
          />
        </>
      )}
    </div>
  );
}
