import {
  getReviewQueueCounts,
  getSiteActivity,
  getSubmissionCounts,
  type ReviewQueueCounts,
  type SiteActivitySummary,
  type SubmissionCounts,
} from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { AdminNav } from "@/components/AdminNav";
import { getAdminActor } from "@/lib/admin-auth";
import { getDb } from "@/lib/db";
import { formatNumber } from "@/lib/format";
import { pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Admin overview"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function OverviewGate({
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
      <p className="eyebrow">Admin console</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

interface KpiCard {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly hint: string;
  readonly live?: boolean;
}

function buildKpis(
  activity: SiteActivitySummary,
  reviews: ReviewQueueCounts,
  submissions: SubmissionCounts,
): readonly KpiCard[] {
  return [
    {
      key: "active",
      label: "Active now",
      value: formatNumber(activity.activeNow),
      hint: "Visitors in the last 5 minutes",
      live: true,
    },
    {
      key: "visitors",
      label: "Unique visitors",
      value: formatNumber(activity.uniqueVisitors),
      hint: "Last 24 hours",
    },
    {
      key: "views",
      label: "Page views",
      value: formatNumber(activity.pageViews),
      hint: "Last 24 hours",
    },
    {
      key: "review",
      label: "Open review work",
      value: formatNumber(reviews.pending + submissions.pending),
      hint: `${formatNumber(reviews.pending)} repos · ${formatNumber(submissions.pending)} recommendations`,
    },
  ];
}

function KpiGrid({ cards }: Readonly<{ cards: readonly KpiCard[] }>) {
  return (
    <div className="admin-kpi-grid">
      {cards.map((card) => (
        <article
          key={card.key}
          className={card.live === true ? "admin-kpi admin-kpi-live" : "admin-kpi"}
        >
          <p className="admin-kpi-label">
            {card.live === true ? <span className="admin-live-dot" aria-hidden="true" /> : null}
            {card.label}
          </p>
          <p className="admin-kpi-value">{card.value}</p>
          <p className="admin-kpi-hint">{card.hint}</p>
        </article>
      ))}
    </div>
  );
}

interface ToolBox {
  readonly href: string;
  readonly kicker: string;
  readonly title: string;
  readonly body: string;
}

function buildTools(
  reviews: ReviewQueueCounts,
  submissions: SubmissionCounts,
  activity: SiteActivitySummary,
): readonly ToolBox[] {
  return [
    {
      href: "/admin/review",
      kicker: "Repository review",
      title: `${formatNumber(reviews.pending)} pending`,
      body: "Approve or dismiss discovered repositories, defer decisions and read the review audit trail.",
    },
    {
      href: "/admin/submissions",
      kicker: "Recommendations",
      title: `${formatNumber(submissions.pending)} pending`,
      body: "Review community repository recommendations and send every decision to the owner's in-app inbox.",
    },
    {
      href: "/admin/users",
      kicker: "Users & sessions",
      title: "Member directory",
      body: "Search accounts, inspect linked provider and session metadata, and sign out a member's sessions.",
    },
    {
      href: "/admin/activity",
      kicker: "Site activity",
      title: `${formatNumber(activity.returningVisitors)} returning`,
      body: "Live, first-party page views and visitor counts from Postgres. No third-party trackers or raw IP storage.",
    },
    {
      href: "/admin/messages",
      kicker: "Messages",
      title: "In-app messages",
      body: "Broadcast to every active member or send one direct message. Delivery stays inside MUGEN.",
    },
    {
      href: "/admin/system",
      kicker: "System",
      title: "Job health",
      body: "Inspect worker runs, recent failures, anti-abuse flags, roles and account bans.",
    },
  ];
}

function ToolBoxes({ tools }: Readonly<{ tools: readonly ToolBox[] }>) {
  return (
    <div className="admin-tool-grid">
      {tools.map((tool) => (
        <Link key={tool.href} href={tool.href} className="admin-tool">
          <span className="admin-tool-kicker">{tool.kicker}</span>
          <strong className="admin-tool-title">{tool.title}</strong>
          <span className="admin-tool-body">{tool.body}</span>
          <span className="admin-tool-arrow" aria-hidden="true">
            Open →
          </span>
        </Link>
      ))}
    </div>
  );
}

export default async function AdminOverviewPage() {
  const access = await getAdminActor();

  if (access.kind === "unauthenticated") {
    return (
      <OverviewGate title="Overview" lede="Sign in with GitHub to open the MUGEN admin console.">
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/admin" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </OverviewGate>
    );
  }

  if (access.kind === "forbidden") {
    return (
      <OverviewGate
        title="Overview"
        lede="The admin console is limited to approved MUGEN administrators."
        notice="This GitHub account does not have admin console access. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </OverviewGate>
    );
  }

  const db = getDb();
  const [activity, reviews, submissions] = await Promise.all([
    getSiteActivity(db, { range: "daily" }),
    getReviewQueueCounts(db),
    getSubmissionCounts(db),
  ]);
  const kpis = buildKpis(activity, reviews, submissions);
  const tools = buildTools(reviews, submissions, activity);

  return (
    <div className="shell admin-console">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">Admin console</p>
          <h1>Overview</h1>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">Signed in as {access.actor.login}</span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <AdminNav current="overview" isAdmin />

      <p className="lede">
        Live signals from Postgres plus shortcuts to every console tool. Metrics are first-party and
        privacy-friendly; no GitHub calls are made while you browse.
      </p>

      <section className="admin-panel" aria-labelledby="admin-kpi-heading">
        <div className="admin-panel-head">
          <h2 id="admin-kpi-heading">Signals</h2>
          <span className="admin-panel-tag">last 24 hours</span>
        </div>
        <KpiGrid cards={kpis} />
      </section>

      <section className="admin-panel" aria-labelledby="admin-tools-heading">
        <div className="admin-panel-head">
          <h2 id="admin-tools-heading">Tool boxes</h2>
          <span className="admin-panel-tag">console</span>
        </div>
        <ToolBoxes tools={tools} />
      </section>

      <section className="admin-panel admin-summary" aria-labelledby="admin-pipeline-heading">
        <div className="admin-panel-head">
          <h2 id="admin-pipeline-heading">Review pipeline</h2>
          <span className="admin-panel-tag">all time</span>
        </div>
        <dl className="admin-summary-grid">
          <div>
            <dt>Repositories pending</dt>
            <dd>{formatNumber(reviews.pending)}</dd>
          </div>
          <div>
            <dt>Repositories approved</dt>
            <dd>{formatNumber(reviews.approved)}</dd>
          </div>
          <div>
            <dt>Repositories dismissed</dt>
            <dd>{formatNumber(reviews.dismissed)}</dd>
          </div>
          <div>
            <dt>Recommendations pending</dt>
            <dd>{formatNumber(submissions.pending)}</dd>
          </div>
          <div>
            <dt>Recommendations approved</dt>
            <dd>{formatNumber(submissions.approved)}</dd>
          </div>
          <div>
            <dt>Recommendations rejected</dt>
            <dd>{formatNumber(submissions.rejected)}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
