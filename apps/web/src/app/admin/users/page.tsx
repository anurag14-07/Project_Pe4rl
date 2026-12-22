import { type AdminUserSummary, InvalidCursorError, listAdminUsers } from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { z } from "zod";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { AdminNav } from "@/components/AdminNav";
import { Pagination } from "@/components/Pagination";
import { getAdminActor } from "@/lib/admin-auth";
import { getDb } from "@/lib/db";
import type { SearchParamsInput } from "@/lib/filters";
import { formatNumber } from "@/lib/format";
import { pageTitle } from "@/lib/site";
import { formatUtcDateTime } from "@/lib/submission-display";

export const metadata: Metadata = {
  title: pageTitle("Admin users"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const USER_LIMIT = 24;

const usersParamsSchema = z.object({
  q: z.string().trim().max(100).optional().catch(undefined),
  cursor: z.string().trim().min(1).max(4096).optional().catch(undefined),
});

type UsersParams = z.infer<typeof usersParamsSchema>;

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  return Array.isArray(value) ? value[0] : value;
}

function parseUsersParams(input: SearchParamsInput): UsersParams {
  const record: Record<string, string> = {};
  for (const key of ["q", "cursor"]) {
    const value = firstValue(input, key);
    if (value !== undefined) record[key] = value;
  }
  const parsed = usersParamsSchema.parse(record);
  return {
    ...(parsed.q !== undefined && parsed.q.length > 0 ? { q: parsed.q } : {}),
    ...(parsed.cursor !== undefined ? { cursor: parsed.cursor } : {}),
  };
}

interface UsersLoadResult {
  readonly items: readonly AdminUserSummary[];
  readonly nextCursor: string | null;
  readonly invalidCursor: boolean;
}

async function loadUsers(params: UsersParams): Promise<UsersLoadResult> {
  const db = getDb();
  const filters = {
    limit: USER_LIMIT,
    ...(params.q !== undefined ? { q: params.q } : {}),
  };
  try {
    return {
      ...(await listAdminUsers(db, {
        ...filters,
        ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
      })),
      invalidCursor: false,
    };
  } catch (error) {
    const isInvalidCursor =
      error instanceof InvalidCursorError ||
      (error instanceof Error && error.name === "InvalidCursorError");
    if (!isInvalidCursor) throw error;
    return {
      ...(await listAdminUsers(db, filters)),
      invalidCursor: true,
    };
  }
}

function UsersGate({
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

function statusLabel(user: AdminUserSummary): string {
  if (user.status === "deleted") return "deleted";
  if (user.status === "banned") return "banned";
  if (user.abuseFlaggedAt !== null) return "flagged";
  return "active";
}

function UserTable({
  users,
  actorId,
}: Readonly<{ users: readonly AdminUserSummary[]; actorId: string }>) {
  return (
    <div className="admin-table-wrap">
      <table className="admin-audit admin-user-table">
        <caption>
          {users.length} {users.length === 1 ? "account" : "accounts"} on this page, newest first.
        </caption>
        <thead>
          <tr>
            <th scope="col">Member</th>
            <th scope="col">Role</th>
            <th scope="col">Status</th>
            <th scope="col">Active sessions</th>
            <th scope="col">Joined</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {users.map((user) => (
            <tr key={user.id}>
              <td>
                <Link className="admin-user-link" href={`/admin/users/${user.id}`}>
                  {user.login}
                </Link>
                {user.id === actorId ? <span className="admin-you">you</span> : null}
                <span className="admin-user-id mono">{user.githubId}</span>
              </td>
              <td>
                <span className={`admin-role admin-role-${user.role}`}>{user.role}</span>
              </td>
              <td>
                <span className={`admin-status-pill admin-status-${statusLabel(user)}`}>
                  {statusLabel(user)}
                </span>
              </td>
              <td>
                <span className="admin-session-count">{formatNumber(user.activeSessionCount)}</span>
                <span className="admin-hint">
                  {user.latestSessionExpiresAt === null
                    ? "no active session"
                    : `latest expires ${formatUtcDateTime(user.latestSessionExpiresAt)}`}
                </span>
              </td>
              <td className="mono">{formatUtcDateTime(user.createdAt)}</td>
              <td>
                <div className="admin-row-actions">
                  <Link className="btn btn-small" href={`/admin/users/${user.id}`}>
                    Inspect
                  </Link>
                  <Link
                    className="btn btn-small"
                    href={`/admin/messages?target=${encodeURIComponent(user.login)}`}
                  >
                    Message
                  </Link>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function AdminUsersPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const access = await getAdminActor();

  if (access.kind === "unauthenticated") {
    return (
      <UsersGate title="Users & sessions" lede="Sign in with GitHub to browse member accounts.">
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/admin/users" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </UsersGate>
    );
  }

  if (access.kind === "forbidden") {
    return (
      <UsersGate
        title="Users & sessions"
        lede="The member directory is limited to approved MUGEN administrators."
        notice="This GitHub account cannot inspect member accounts. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </UsersGate>
    );
  }

  const params = parseUsersParams(await searchParams);
  const result = await loadUsers(params);

  return (
    <div className="shell admin-console">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">Admin console</p>
          <h1>Users &amp; sessions</h1>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">Signed in as {access.actor.login}</span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <AdminNav current="users" isAdmin />

      <p className="lede">
        Member accounts stored in Postgres. Session rows are counted without reading session tokens;
        OAuth access tokens are never stored.
      </p>

      <section className="admin-panel" aria-labelledby="admin-user-search-heading">
        <div className="admin-panel-head">
          <h2 id="admin-user-search-heading">Find a member</h2>
          <span className="admin-panel-tag">GitHub login</span>
        </div>
        <search>
          <form className="admin-search" method="get" action="/admin/users">
            <label className="admin-field" htmlFor="admin-user-search">
              Search by login
              <input
                id="admin-user-search"
                type="search"
                name="q"
                defaultValue={params.q ?? ""}
                maxLength={100}
                autoComplete="off"
                placeholder="octocat"
              />
            </label>
            <button type="submit" className="btn btn-primary">
              Search
            </button>
            {params.q !== undefined ? (
              <Link className="btn btn-ghost" href="/admin/users">
                Clear
              </Link>
            ) : null}
          </form>
        </search>
      </section>

      {result.invalidCursor ? (
        <p className="notice" role="status">
          That page link was invalid, so the first page of the member directory is shown.
        </p>
      ) : null}

      <section className="admin-panel" aria-labelledby="admin-user-results-heading">
        <div className="admin-panel-head">
          <h2 id="admin-user-results-heading">
            {params.q === undefined ? "All members" : `Matches for “${params.q}”`}
          </h2>
          <span className="admin-panel-tag">{formatNumber(result.items.length)} shown</span>
        </div>

        {result.items.length === 0 ? (
          <div className="empty-state">
            <h3>No accounts found</h3>
            <p>
              {params.q === undefined
                ? "No member accounts have been created yet."
                : "No member login matches that search. Try a shorter or different GitHub username."}
            </p>
            {params.q !== undefined ? (
              <Link className="btn" href="/admin/users">
                Show all members
              </Link>
            ) : null}
          </div>
        ) : (
          <>
            <UserTable users={result.items} actorId={access.actor.id} />
            <Pagination
              path="/admin/users"
              params={{ q: params.q }}
              nextCursor={result.nextCursor}
              hasPrevious={params.cursor !== undefined}
            />
          </>
        )}
      </section>
    </div>
  );
}
