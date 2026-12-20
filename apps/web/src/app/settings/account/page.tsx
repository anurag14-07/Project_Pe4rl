import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { ACCOUNT_DELETE_CONFIRMATION, accountActionErrorMessage } from "@/lib/account";
import { getClaimActor } from "@/lib/claim-auth";
import type { SearchParamsInput } from "@/lib/filters";
import { pageTitle } from "@/lib/site";
import { deleteAccountAction } from "./actions";

export const metadata: Metadata = {
  title: pageTitle("Account settings"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  return Array.isArray(value) ? value[0] : value;
}

function AccountGate({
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
      <p className="eyebrow">Account</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

export default async function AccountSettingsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const access = await getClaimActor();

  if (access.kind === "unauthenticated") {
    return (
      <AccountGate
        title="Account settings"
        lede="Sign in with GitHub to export or delete your OSQuest data."
      >
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/settings/account" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </AccountGate>
    );
  }

  if (access.kind === "banned") {
    return (
      <AccountGate
        title="Account settings"
        lede="Account settings are unavailable for this account."
        notice="This account cannot export or delete data while banned. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </AccountGate>
    );
  }

  const params = await searchParams;
  const errorMessage = accountActionErrorMessage(firstValue(params, "error"));

  return (
    <div className="shell settings-page">
      <header className="page-heading">
        <p className="eyebrow">Account</p>
        <h1>Account settings</h1>
        <p className="lede">
          Download a copy of the data OSQuest stores about @{access.actor.login}, or delete your
          account. Browsing never requires an account.
        </p>
      </header>

      {errorMessage !== null ? (
        <div className="notice notice-error" role="alert">
          {errorMessage}
        </div>
      ) : null}

      <nav className="settings-subnav" aria-label="Settings sections">
        <Link href="/settings/profile">Profile settings</Link>
        <Link href="/points">Points history</Link>
        <Link href="/privacy">Privacy policy</Link>
      </nav>

      <section className="settings-section" aria-labelledby="account-export-heading">
        <h2 id="account-export-heading">Export your data</h2>
        <p>
          Download a JSON file with everything stored about your account: profile details, linked
          GitHub account identifiers, claims, point ledger events and totals, repository
          submissions, in-app notifications, and owned or equipped decorations.
        </p>
        <p className="settings-help">
          The export excludes session identifiers and OAuth tokens (OSQuest never stores OAuth
          tokens). You can request up to five exports per hour.
        </p>
        <p>
          <a className="btn btn-primary" href="/api/account/export" download>
            Download JSON export
          </a>
        </p>
      </section>

      <section className="settings-section" aria-labelledby="account-delete-heading">
        <h2 id="account-delete-heading">Delete your account</h2>
        <p>
          Deleting your account immediately signs you out everywhere, unlinks GitHub, and removes
          your profile details, email address, notifications, owned and equipped decorations, and
          queued emails.
        </p>
        <p className="settings-help">
          Claims, point ledger events, submissions and audit history are kept under a pseudonymous
          tombstone (your numeric user ID and the name &quot;Deleted user&quot;) so the append-only
          points ledger and historical totals stay consistent. Nothing in the tombstone identifies
          you, and claims or submissions cannot be relinked to a new account.
        </p>
        <form action={deleteAccountAction} className="settings-form">
          <div className="settings-section">
            <label htmlFor="account-delete-confirm">
              Type {ACCOUNT_DELETE_CONFIRMATION} to confirm deletion
            </label>
            <input
              id="account-delete-confirm"
              name="confirm"
              type="text"
              autoComplete="off"
              spellCheck={false}
              required
              pattern={ACCOUNT_DELETE_CONFIRMATION}
            />
            <button type="submit" className="btn">
              Delete account
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
