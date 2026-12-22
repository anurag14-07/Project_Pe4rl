import {
  type AbuseFlaggedUserRecord,
  type JobRunRecord,
  listAbuseFlaggedUsers,
  listFailedJobRuns,
  listLatestJobRuns,
} from "@osquest/db";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { AdminNav } from "@/components/AdminNav";
import { BanUnbanButton, RoleManagementForm } from "@/components/AdminSystemActions";
import { getAdminActor } from "@/lib/admin-auth";
import { getDb } from "@/lib/db";
import { pageTitle } from "@/lib/site";
import { formatUtcDateTime, truncateText } from "@/lib/submission-display";

export const metadata: Metadata = {
  title: pageTitle("Admin system"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const ROW_LIMIT = 50;
const MAX_STATS_LENGTH = 280;

function SystemGate({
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
      <p className="eyebrow">Admin system</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

function formatStats(stats: Record<string, unknown>): string {
  try {
    return truncateText(JSON.stringify(stats) ?? "{}", MAX_STATS_LENGTH);
  } catch {
    return "[unserializable]";
  }
}

function LatestJobsTable({ runs }: Readonly<{ runs: readonly JobRunRecord[] }>) {
  if (runs.length === 0) {
    return <p className="empty-state">No job runs recorded yet.</p>;
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-audit">
        <caption>Most recent run per job ({runs.length}), newest first (UTC).</caption>
        <thead>
          <tr>
            <th scope="col">Job</th>
            <th scope="col">Status</th>
            <th scope="col">Started</th>
            <th scope="col">Finished</th>
            <th scope="col">Stats</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id}>
              <td className="mono">{run.name}</td>
              <td>{run.status}</td>
              <td className="mono">{formatUtcDateTime(run.startedAt)}</td>
              <td className="mono">{formatUtcDateTime(run.finishedAt)}</td>
              <td className="mono">{formatStats(run.stats)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FailedJobsTable({ runs }: Readonly<{ runs: readonly JobRunRecord[] }>) {
  if (runs.length === 0) {
    return <p className="empty-state">No failed job runs recorded.</p>;
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-audit">
        <caption>Most recent failed job runs ({runs.length}), newest first (UTC).</caption>
        <thead>
          <tr>
            <th scope="col">Job</th>
            <th scope="col">Started</th>
            <th scope="col">Finished</th>
            <th scope="col">Stats</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id}>
              <td className="mono">{run.name}</td>
              <td className="mono">{formatUtcDateTime(run.startedAt)}</td>
              <td className="mono">{formatUtcDateTime(run.finishedAt)}</td>
              <td className="mono">{formatStats(run.stats)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AbuseTable({ users }: Readonly<{ users: readonly AbuseFlaggedUserRecord[] }>) {
  if (users.length === 0) {
    return <p className="empty-state">No accounts have been flagged by anti-abuse hooks.</p>;
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-audit">
        <caption>Accounts flagged for review ({users.length}), newest flag first (UTC).</caption>
        <thead>
          <tr>
            <th scope="col">User</th>
            <th scope="col">Role</th>
            <th scope="col">Flagged</th>
            <th scope="col">Reason</th>
            <th scope="col">Status</th>
            <th scope="col">Action</th>
          </tr>
        </thead>
        <tbody>
          {users.map((user) => {
            const banned = user.bannedAt !== null;
            return (
              <tr key={user.id}>
                <td className="mono">{user.login}</td>
                <td>{user.role}</td>
                <td className="mono">{formatUtcDateTime(user.abuseFlaggedAt)}</td>
                <td>{user.abuseFlagReason}</td>
                <td>{banned ? `banned ${formatUtcDateTime(user.bannedAt)}` : "active"}</td>
                <td>
                  <BanUnbanButton userId={user.id} login={user.login} banned={banned} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default async function AdminSystemPage() {
  const access = await getAdminActor();

  if (access.kind === "unauthenticated") {
    return (
      <SystemGate
        title="System status"
        lede="Sign in with GitHub to inspect worker runs and flagged accounts."
      >
        <form action={signInWithGitHub}>
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </SystemGate>
    );
  }

  if (access.kind === "forbidden") {
    return (
      <SystemGate
        title="System status"
        lede="System administration is limited to approved MUGEN administrators."
        notice="This GitHub account does not have system administration access. Reviewers cannot manage users or jobs."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </SystemGate>
    );
  }

  const db = getDb();
  const [latestRuns, failedRuns, flaggedUsers] = await Promise.all([
    listLatestJobRuns(db, { limit: ROW_LIMIT }),
    listFailedJobRuns(db, { limit: ROW_LIMIT }),
    listAbuseFlaggedUsers(db, { limit: ROW_LIMIT }),
  ]);

  return (
    <div className="shell admin-console">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">Admin system</p>
          <h1>System status</h1>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">Signed in as {access.actor.login}</span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <AdminNav current="system" isAdmin />

      <p className="lede">
        Worker job health, recent failures and anti-abuse flags. Ban/unban and role changes are
        audit-logged; banned reviewers and administrators lose access immediately.
      </p>

      <section aria-labelledby="latest-jobs-heading">
        <h2 id="latest-jobs-heading">Latest job runs</h2>
        <LatestJobsTable runs={latestRuns} />
      </section>

      <section aria-labelledby="failed-jobs-heading">
        <h2 id="failed-jobs-heading">Failed job runs</h2>
        <FailedJobsTable runs={failedRuns} />
      </section>

      <section aria-labelledby="abuse-flags-heading">
        <h2 id="abuse-flags-heading">Abuse-flagged accounts</h2>
        <AbuseTable users={flaggedUsers} />
      </section>

      <section aria-labelledby="role-management-heading">
        <h2 id="role-management-heading" className="admin-card-section">
          Role management
        </h2>
        <p className="admin-hint">
          Promote a contributor to <code>reviewer</code> so they can approve or reject submissions.
          Admin rights still require membership in the server-side allow-list.
        </p>
        <RoleManagementForm />
      </section>
    </div>
  );
}
