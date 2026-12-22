import type { Metadata } from "next";
import Link from "next/link";
import { canonicalUrl, pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Privacy"),
  description:
    "What MUGEN stores when you browse, sign in with GitHub, claim issues, earn EXP, submit repositories, receive in-app notifications, export data, or delete your account.",
  alternates: { canonical: canonicalUrl("/privacy") },
};

export default function PrivacyPage() {
  return (
    <div className="shell prose">
      <h1>Privacy</h1>
      <p className="lede">
        MUGEN is a small, hand-curated board for finding open-source issues to work on. This page
        describes exactly what is stored, why, and how to export or delete it.
      </p>

      <h2>Browsing without an account</h2>
      <p>
        You can browse repositories, issues, public profiles, and leaderboards without signing in.
        Browsing does not create an account and sets no analytics or advertising cookies. MUGEN
        loads no third-party trackers or external analytics scripts.
      </p>
      <p>
        We do collect first-party, privacy-friendly page-view counts so administrators can see which
        pages are used. When JavaScript is enabled and your browser does not send Do Not Track, a
        small beacon sends the page pathname to our own <code>/api/analytics/collect</code>{" "}
        endpoint. We store the normalized path, the timestamp, and a keyed HMAC digest derived from
        your IP address and user agent; the raw IP address and user agent are never stored in this
        table, and the digest is used only to count unique and returning visitors. Admin and API
        paths are not tracked. These analytics are stored in our own Postgres database and are not
        shared with third parties.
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

      <h2>What you create on MUGEN</h2>
      <ul>
        <li>
          <strong>Claims:</strong> the issue you claim, when you claimed it, the issue rating,
          difficulty tier, and EXP frozen at claim time, status and status reasons, and any resolved
          pull request URL, number, and node ID.
        </li>
        <li>
          <strong>EXP ledger:</strong> append-only entries for awards and reversals, including EXP
          amounts, reason, timestamps, and repository or pull request metadata. Ledger entries are
          never edited or deleted; reversals are added as new negative entries.
        </li>
        <li>
          <strong>Submissions:</strong> the repository URL, owner, name, project name, description,
          what support you want from MUGEN, declared relationship to the repository, review status
          and reasons, curator decision messages, and the stored repository facts and checks the
          worker fetched to evaluate it.
        </li>
        <li>
          <strong>Notifications and admin messages:</strong> in-app notification titles, bodies,
          links, read times, stored payload metadata, and messages sent to you by site admins.
          Notifications are delivered in-app only.
        </li>
        <li>
          <strong>Profile and decorations:</strong> profile visibility settings, owned decorations,
          equipped frame and badges, and public display name, avatar, and login.
        </li>
        <li>
          <strong>Audit history:</strong> administrative and security-relevant actions keyed to your
          numeric user ID, such as a deletion tombstone, admin message sends, or abuse review.
        </li>
      </ul>

      <h2>Why we use it</h2>
      <p>
        We use this data to run your account, record and verify claims, keep the EXP ledger
        consistent, calculate leaderboards and decorations, show your public profile if you make it
        public, show in-app notifications, review repository submissions, prevent abuse, and satisfy
        security and audit needs. Public pages show your login, avatar, display name, profile
        activity, EXP, decorations, and repositories only according to your privacy settings. Your
        email address is never shown on public pages.
      </p>

      <h2>Sharing</h2>
      <p>
        We do not sell data. Data is processed by the infrastructure providers that host the site,
        database, and worker, and by GitHub for sign-in. When you open a GitHub issue from MUGEN,
        you leave MUGEN and GitHub&apos;s own privacy policy applies.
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
        and owned and equipped decorations, and clears your name, email, avatar, and login. It also
        disables future sign-in. Claims, ledger entries, submissions, and audit rows are kept under
        a pseudonymous tombstone (your numeric user ID and &quot;Deleted user&quot;) because the EXP
        ledger and historical totals are append-only. Backups are retained for a limited period (no
        more than 14 days) and used only for disaster recovery, after which deleted personal data
        ages out of backups too.
      </p>

      <h2>Cookies</h2>
      <p>
        Signed-in browsers store only the essential Auth.js cookies needed for session and sign-in
        (session, CSRF, callback URL, and short-lived OAuth state). They are HttpOnly where
        applicable, Secure in production, and SameSite=Lax. We use no advertising or analytics
        cookies; first-party page-view analytics is cookie-free and does not create a persistent
        visitor identifier in your browser.
      </p>

      <h2>Children and changes</h2>
      <p>
        MUGEN is intended for people who can use GitHub under GitHub&apos;s terms. If this policy
        changes materially, the updated text will be published here with a new effective date.
        Questions about your data can be raised through the project&apos;s public issue tracker.
      </p>

      <h2>Terms</h2>
      <p>
        Use of MUGEN is also covered by the <Link href="/terms">Terms of use</Link>.
      </p>

      <p className="settings-help">Effective date: 21 December 2026.</p>
    </div>
  );
}
