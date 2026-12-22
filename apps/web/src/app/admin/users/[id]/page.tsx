import { type AdminUserDetail, getAdminUserDetail } from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { AdminNav } from "@/components/AdminNav";
import { AdminUserSessionActions } from "@/components/AdminUserSessionActions";
import { getAdminActor } from "@/lib/admin-auth";
import { getDb } from "@/lib/db";
import { formatNumber } from "@/lib/format";
import { pageTitle } from "@/lib/site";
import { formatUtcDateTime } from "@/lib/submission-display";

export const metadata: Metadata = {
  title: pageTitle("Admin user"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
      <p className="eyebrow">Admin users</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

function statusLabel(user: AdminUserDetail): string {
  if (user.status === "deleted") return "deleted";
  if (user.status === "banned") return "banned";
  if (user.abuseFlaggedAt !== null) return "flagged";
  return "active";
}

function AccountTable({ user }: Readonly<{ user: AdminUserDetail }>) {
  if (user.accounts.length === 0) {
    return <p className="admin-hint">No linked sign-in providers are stored for this account.</p>;
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-audit">
        <caption>Linked sign-in providers. OAuth access tokens are not stored.</caption>
        <thead>
          <tr>
            <th scope="col">Provider</th>
            <th scope="col">Provider account</th>
            <th scope="col">Type</th>
            <th scope="col">Scope</th>
            <th scope="col">Linked</th>
            <th scope="col">Updated</th>
          </tr>
        </thead>
        <tbody>
          {user.accounts.map((account) => (
            <tr key={`${account.provider}:${account.providerAccountId}`}>
              <td className="mono">{account.provider}</td>
              <td className="mono">{account.providerAccountId}</td>
              <td>{account.type}</td>
              <td className="mono">{account.scope ?? "—"}</td>
              <td className="mono">{formatUtcDateTime(account.createdAt)}</td>
              <td className="mono">{formatUtcDateTime(account.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SessionTable({ user }: Readonly<{ user: AdminUserDetail }>) {
  if (user.sessions.length === 0) {
    return <p className="admin-hint">No database session rows are stored for this account.</p>;
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-audit">
        <caption>
          Session metadata only — tokens are never selected or shown. Showing {user.sessions.length}{" "}
          of {formatNumber(user.totalSessionCount)} stored rows, newest expiry first.
        </caption>
        <thead>
          <tr>
            <th scope="col">Created</th>
            <th scope="col">Updated</th>
            <th scope="col">Expires</th>
            <th scope="col">State</th>
          </tr>
        </thead>
        <tbody>
          {user.sessions.map((session) => {
            const expired = session.expires.getTime() <= Date.now();
            return (
              <tr key={`${session.createdAt.toISOString()}:${session.expires.toISOString()}`}>
                <td className="mono">{formatUtcDateTime(session.createdAt)}</td>
                <td className="mono">{formatUtcDateTime(session.updatedAt)}</td>
                <td className="mono">{formatUtcDateTime(session.expires)}</td>
                <td>
                  <span
                    className={
                      expired
                        ? "admin-status-pill admin-status-expired"
                        : "admin-status-pill admin-status-active"
                    }
                  >
                    {expired ? "expired" : "active"}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function UserProfile({ user }: Readonly<{ user: AdminUserDetail }>) {
  return (
    <section className="admin-panel" aria-labelledby="admin-user-profile-heading">
      <div className="admin-panel-head">
        <h2 id="admin-user-profile-heading">Profile</h2>
        <span className={`admin-status-pill admin-status-${statusLabel(user)}`}>
          {statusLabel(user)}
        </span>
      </div>
      <dl className="admin-summary-grid admin-user-facts">
        <div>
          <dt>GitHub login</dt>
          <dd className="mono">{user.login}</dd>
        </div>
        <div>
          <dt>GitHub ID</dt>
          <dd className="mono">{user.githubId}</dd>
        </div>
        <div>
          <dt>Role</dt>
          <dd>
            <span className={`admin-role admin-role-${user.role}`}>{user.role}</span>
          </dd>
        </div>
        <div>
          <dt>Joined</dt>
          <dd className="mono">{formatUtcDateTime(user.createdAt)}</dd>
        </div>
        <div>
          <dt>Last updated</dt>
          <dd className="mono">{formatUtcDateTime(user.updatedAt)}</dd>
        </div>
        <div>
          <dt>Active sessions</dt>
          <dd>{formatNumber(user.activeSessionCount)}</dd>
        </div>
        <div>
          <dt>Latest expiry</dt>
          <dd className="mono">{formatUtcDateTime(user.latestSessionExpiresAt)}</dd>
        </div>
        <div>
          <dt>Stored session rows</dt>
          <dd>{formatNumber(user.totalSessionCount)}</dd>
        </div>
      </dl>
      {user.bannedAt !== null ? (
        <p className="notice notice-error">Banned {formatUtcDateTime(user.bannedAt)}.</p>
      ) : null}
      {user.deletedAt !== null ? (
        <p className="notice notice-error">Deleted {formatUtcDateTime(user.deletedAt)}.</p>
      ) : null}
      {user.abuseFlaggedAt !== null ? (
        <p className="notice">
          Abuse flag from {formatUtcDateTime(user.abuseFlaggedAt)}:{" "}
          {user.abuseFlagReason ?? "no reason recorded"}.
        </p>
      ) : null}
    </section>
  );
}

export default async function AdminUserDetailPage({
  params,
}: Readonly<{ params: Promise<{ id: string }> }>) {
  const access = await getAdminActor();

  if (access.kind === "unauthenticated") {
    return (
      <DetailGate title="Member detail" lede="Sign in with GitHub to inspect a member account.">
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/admin/users" />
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
        title="Member detail"
        lede="Member details are limited to approved MUGEN administrators."
        notice="This GitHub account cannot inspect member accounts. If you believe this is a mistake, contact the site owner."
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
  const userId = UUID_PATTERN.test(id) ? id : null;
  const user = userId === null ? null : await getAdminUserDetail(getDb(), { userId });

  if (user === null) {
    return (
      <div className="shell admin-console">
        <div className="admin-heading">
          <div>
            <p className="eyebrow">Admin console</p>
            <h1>Member detail</h1>
          </div>
          <form action={signOutOfOsQuest} className="admin-session">
            <span className="mono">Signed in as {access.actor.login}</span>
            <button type="submit" className="btn btn-ghost">
              Sign out
            </button>
          </form>
        </div>
        <AdminNav current="users" isAdmin />
        <div className="empty-state">
          <h2>Account not found</h2>
          <p>That member ID is not a stored MUGEN account, or the account was removed.</p>
          <Link className="btn" href="/admin/users">
            Back to all members
          </Link>
        </div>
      </div>
    );
  }

  const isSelf = user.id === access.actor.id;

  return (
    <div className="shell admin-console">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">Admin console</p>
          <h1>{user.login}</h1>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">Signed in as {access.actor.login}</span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <AdminNav current="users" isAdmin />

      <div className="admin-detail-actions">
        <Link className="btn btn-ghost" href="/admin/users">
          ← All members
        </Link>
        <Link className="btn" href={`/admin/messages?target=${encodeURIComponent(user.login)}`}>
          Message @{user.login}
        </Link>
      </div>

      <p className="lede">
        Non-secret account and session metadata from Postgres. Session tokens are never selected,
        returned or logged.
      </p>

      <UserProfile user={user} />

      <section className="admin-panel" aria-labelledby="admin-user-accounts-heading">
        <div className="admin-panel-head">
          <h2 id="admin-user-accounts-heading">Sign-in providers</h2>
          <span className="admin-panel-tag">{formatNumber(user.accounts.length)} linked</span>
        </div>
        <AccountTable user={user} />
      </section>

      <section className="admin-panel" aria-labelledby="admin-user-sessions-heading">
        <div className="admin-panel-head">
          <h2 id="admin-user-sessions-heading">Sessions</h2>
          <span className="admin-panel-tag">
            {formatNumber(user.activeSessionCount)} active / {formatNumber(user.totalSessionCount)}{" "}
            stored
          </span>
        </div>
        <SessionTable user={user} />
      </section>

      {isSelf ? (
        <p className="notice">
          This is your own account. Use Sign out above to end your current session; self-revocation
          is blocked in the member action.
        </p>
      ) : (
        <AdminUserSessionActions
          userId={user.id}
          login={user.login}
          activeSessionCount={user.activeSessionCount}
        />
      )}
    </div>
  );
}
