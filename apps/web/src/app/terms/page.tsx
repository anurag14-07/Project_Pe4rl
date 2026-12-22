import type { Metadata } from "next";
import Link from "next/link";
import { canonicalUrl, pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Terms"),
  description:
    "The plain-language rules for using MUGEN, claiming issues, earning EXP, and submitting repositories.",
  alternates: { canonical: canonicalUrl("/terms") },
};

export default function TermsPage() {
  return (
    <div className="shell prose">
      <h1>Terms of use</h1>
      <p className="lede">
        MUGEN helps contributors find curated open-source repositories and their open issues. By
        using the site, you agree to these plain-language rules.
      </p>

      <h2>Your GitHub account</h2>
      <p>
        Signing in uses GitHub OAuth. You are responsible for your GitHub account and for following
        GitHub&apos;s terms and the rules of any repository you contribute to. MUGEN only requests
        the <code>read:user</code> scope and never stores OAuth access tokens.
      </p>

      <h2>Claims and EXP</h2>
      <p>
        Starting a claim records your intent to work on an issue and sends you to the issue on
        GitHub. Claims are limited to five active claims per account. When a pull request authored
        by you merges and closes the claimed issue, the worker may award the EXP frozen on the
        claim; if the pull request is reverted or the issue is reopened, a reversal entry may be
        added to the append-only ledger.
      </p>
      <p>
        EXP, levels, decorations, and leaderboard positions are a fun record of contribution. They
        have no monetary value, are not redeemable, and may be reversed or flagged for review when a
        merge is reverted, a submission is found to be fraudulent, or automated abuse is suspected.
        Attempts to farm EXP, manipulate claims, or bypass rate limits are not allowed.
      </p>

      <h2>Repository submissions</h2>
      <p>
        You can share a repository you own on <Link href="/my-repo">My repo</Link>. By submitting,
        you confirm that the information is accurate and that you are authorized to submit the
        repository. MUGEN checks ownership and whether the repository is public before human review,
        and a curator reviews submission quality before listing. Submissions may be approved,
        rejected, deferred, or removed at any time, and curators communicate decisions through
        in-app notifications. Listing does not transfer ownership of any repository or change its
        license.
      </p>

      <h2>Acceptable use</h2>
      <ul>
        <li>Do not interfere with the site, its database, the worker, or other users.</li>
        <li>
          Do not scrape, automate, or script requests in a way that bypasses rate limits, origin
          checks, or access controls.
        </li>
        <li>Do not submit malicious, misleading, or unlawful content.</li>
        <li>Do not impersonate another person or attempt to access data that is not yours.</li>
      </ul>

      <h2>Content and availability</h2>
      <p>
        Repository facts and issues displayed on MUGEN are cached from GitHub and may be delayed or
        incomplete; the canonical source is GitHub. MUGEN is provided as-is without warranties, and
        features may change or be unavailable. To the fullest extent permitted by law, the site
        owner is not liable for indirect or consequential losses arising from use of the site.
      </p>

      <h2>Account deletion</h2>
      <p>
        You can export or delete your account from{" "}
        <Link href="/settings/account">Account settings</Link>. Deletion removes your personal
        profile and sign-in links while keeping the append-only ledger, claims, and submissions
        under a pseudonymous tombstone, as described in the{" "}
        <Link href="/privacy">Privacy policy</Link>.
      </p>

      <h2>First-party analytics</h2>
      <p>
        MUGEN records cookie-free page-view counts in its own database for an admin-only Site
        activity dashboard. We store only the page path, a timestamp, and a keyed visitor digest; we
        do not store raw IP addresses, user agents, or cross-site identifiers, and we respect Do Not
        Track. These counts are used only to understand aggregate site usage and are not used for
        advertising or sold to third parties. See the <Link href="/privacy">Privacy policy</Link>{" "}
        for details.
      </p>

      <h2>Changes</h2>
      <p>
        These terms may be updated as MUGEN changes; the current version is always published on this
        page. Continued use after an update means you accept the revised terms.
      </p>

      <p className="settings-help">Effective date: 21 December 2026.</p>
    </div>
  );
}
