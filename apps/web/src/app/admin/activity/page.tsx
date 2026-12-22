import { getSiteActivity } from "@osquest/db";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { AdminActivityDashboard } from "@/components/AdminActivityDashboard";
import { AdminNav } from "@/components/AdminNav";
import { getAdminActor } from "@/lib/admin-auth";
import { getDb } from "@/lib/db";
import { pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Site activity"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function ActivityGate({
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
      <p className="eyebrow">Site activity</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

export default async function AdminActivityPage() {
  const access = await getAdminActor();

  if (access.kind === "unauthenticated") {
    return (
      <ActivityGate
        title="Site activity"
        lede="Sign in with GitHub to view first-party site activity."
      >
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/admin/activity" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </ActivityGate>
    );
  }

  if (access.kind === "forbidden") {
    return (
      <ActivityGate
        title="Site activity"
        lede="Site activity is limited to approved MUGEN administrators."
        notice="This GitHub account cannot view site activity. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </ActivityGate>
    );
  }

  const initial = await getSiteActivity(getDb(), { range: "daily" });

  return (
    <div className="shell admin-console">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Site activity</h1>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">Signed in as {access.actor.login}</span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <AdminNav current="activity" isAdmin />

      <p className="lede">
        Live, privacy-friendly analytics from first-party page views stored in Postgres. No
        third-party trackers, cookies, or raw IP addresses are kept.
      </p>

      <AdminActivityDashboard initial={initial} />
    </div>
  );
}
