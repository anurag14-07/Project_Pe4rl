import type { Metadata } from "next";
import Link from "next/link";
import { canonicalUrl, pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Privacy"),
  description:
    "What OSQuest stores when you browse, sign in with GitHub, claim issues, earn points, submit repositories, export data, or delete your account.",
  alternates: { canonical: canonicalUrl("/privacy") },
};

export default function PrivacyPage() {
  return (
    <div className="shell prose">
      <h1>Privacy</h1>
      <p className="lede">
        OSQuest is a small, hand-curated board for finding open-source issues to work on. This page
        describes exactly what is stored, why, and how to export or delete it.
      </p>

      <h2>Browsing without an account</h2>
      <p>
        You can browse repositories, issues, public profiles, and leaderboards without signing in.
        Browsing does not create an account, write to the application database, or set analytics or
        advertising cookies. OSQuest sets no third-party trackers and loads no analytics scripts.
      </p>
      <p>
        Like most web servers, the hosting platform&apos;s access logs record basic technical
        information needed to run and secure the site, such as the HTTP method, path, response
        status, duration, and network details like your IP address. Our application&apos;s own
        structured request log records only a per-request ID, HTTP method, and path — never query
        strings, authentication headers, cookies, request bodies, email addresses, or IP addresses.
        Error logs and optional error reports are scrubbed and include only the error type, message,
        stack trace, and sanitized route context; they omit request headers, cookies, bodies,
        tokens, and user identities.
      </p>

      <h2>What is stored when you sign in</h2>
      <p>
        Sign-in uses GitHub OAuth with the minimum <code>read:user</code> scope. GitHub sends us
        your numeric GitHub user ID, login, display name, avatar URL, and public email address if
        you have one. OAuth access tokens are discarded when the sign-in completes and are never
        stored in the database, logs, or error reports. A random session token is stored in Postgres
        and linked to an HttpOnly, SameSite=Lax cookie in your browser; the cookie is Secure and
        prefixed when the site is served over HTTPS. Signing out or deleting your account removes
        the server-side session, and account deletion also clears browser session cookies on a
        best-effort basis.
      </p>

      <h2>What you create on OSQuest</h2>
      <ul>
        <li>
          <strong>Claims:</strong> the issue you claim, when you claimed it, the issue rating,
          difficulty tier, and points frozen at claim time, status and status reasons, and any
          resolved pull request URL, number, and node ID.
        </li>
        <li>
          <strong>Points ledger:</strong> append-only entries for awards and reversals, including
          points, reason, timestamps, and repository or pull request metadata. Ledger entries are
          never edited or deleted; reversals are added as new negative entries.
        </li>
        <li>
          <strong>Submissions:</strong> the repository URL, owner, name, pitch, declared
          relationship to the repository, review status and reasons, and the stored repository facts
          and checks the worker fetched to evaluate it.
        </li>
        <li>
          <strong>Notifications:</strong> in-app notification titles, bodies, links, read times, and
          stored payload metadata. If you enable email notifications, the rendered notification
          email is queued in the email outbox and sent through our email provider; delivery records
          include the recipient address, subject, and send status.
        </li>
        <li>
          <strong>Profile and decorations:</strong> profile visibility and email-notification
          settings, owned decorations, equipped frame and badges, and public display name, avatar,
          and login.
        </li>
        <li>
          <strong>Audit history:</strong> administrative and security-relevant actions keyed to your
          numeric user ID, such as a deletion tombstone or abuse review.
        </li>
      </ul>

      <h2>Why we use it</h2>
      <p>
        We use this data to run your account, record and verify claims, keep the points ledger
        consistent, calculate leaderboards and decorations, show your public profile if you make it
        public, send optional notifications, review repository submissions, prevent abuse, and
        satisfy security and audit needs. Public pages show your login, avatar, display name,
        profile activity, points, decorations, and repositories only according to your privacy
        settings. Your email address is never shown on public pages.
      </p>

      <h2>Sharing</h2>
      <p>
        We do not sell data. Data is processed by the infrastructure providers that host the site,
        database, and worker, by GitHub for sign-in, and by the email provider only when email
        notifications are enabled. When you open a GitHub issue from OSQuest, you leave OSQuest and
        GitHub&apos;s own privacy policy applies.
      </p>

      <h2>Export and deletion</h2>
      <p>
        Signed-in users can download a JSON copy of their stored data at{" "}
        <Link href="/settings/account">Account settings</Link>. The export includes profile fields,
        linked GitHub account identifiers (without tokens), claims, ledger events and totals,
        submissions, notifications, and decorations.
      </p>
      <p>
        Deleting your account immediately removes sessions, linked OAuth accounts, notifications,
        owned and equipped decorations, and queued emails, and clears your name, email, avatar, and
        login. It also disables future sign-in. Claims, ledger entries, submissions, and audit rows
        are kept under a pseudonymous tombstone (your numeric user ID and &quot;Deleted user&quot;)
        because the points ledger and historical totals are append-only. Backups are retained for a
        limited period (no more than 14 days) and used only for disaster recovery, after which
        deleted personal data ages out of backups too.
      </p>

      <h2>Cookies</h2>
      <p>
        Signed-in browsers store only the essential Auth.js cookies needed for session and sign-in
        (session, CSRF, callback URL, and short-lived OAuth state). They are HttpOnly where
        applicable, Secure in production, and SameSite=Lax. We use no advertising or analytics
        cookies.
      </p>

      <h2>Children and changes</h2>
      <p>
        OSQuest is intended for people who can use GitHub under GitHub&apos;s terms. If this policy
        changes materially, the updated text will be published here with a new effective date.
        Questions about your data can be raised through the project&apos;s public issue tracker.
      </p>

      <h2>Terms</h2>
      <p>
        Use of OSQuest is also covered by the <Link href="/terms">Terms of use</Link>.
      </p>

      <p className="settings-help">Effective date: 20 December 2026.</p>
    </div>
  );
}
