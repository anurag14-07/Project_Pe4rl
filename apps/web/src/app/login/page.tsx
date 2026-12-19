import type { Metadata } from "next";
import Link from "next/link";
import { safeCallbackUrl } from "@/lib/callback-url";
import type { SearchParamsInput } from "@/lib/filters";
import { pageTitle } from "@/lib/site";
import { signInWithGitHub } from "./actions";

export const metadata: Metadata = {
  title: pageTitle("Sign in"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Login interstitial. Preserves the original intent through a validated
 * same-origin `callbackUrl` (for claims: back to `/api/claims/start?issue=...`,
 * which records the claim and only then redirects to github.com).
 */
export default async function LoginPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const params = await searchParams;
  const callbackUrl = safeCallbackUrl(firstValue(params, "callbackUrl"), "/claims");
  const isClaim = callbackUrl.startsWith("/api/claims/start");

  return (
    <div className="shell admin-gate">
      <p className="eyebrow">Account</p>
      <h1>Sign in to OSQuest</h1>
      <p className="lede">
        {isClaim
          ? "Sign in with GitHub to record your claim on this issue. After the claim is saved you will be sent to the issue on GitHub."
          : "Sign in with GitHub to track the issues you are working on and the points you have earned."}
      </p>
      <form action={signInWithGitHub} className="login-form">
        <input type="hidden" name="callbackUrl" value={callbackUrl} />
        <button type="submit" className="btn btn-primary">
          Continue with GitHub
        </button>
      </form>
      <p className="admin-hint">
        OSQuest requests only the <code>read:user</code> scope to read your GitHub username. It
        never stores OAuth access tokens. <Link href="/">Back to browsing</Link>
      </p>
    </div>
  );
}
