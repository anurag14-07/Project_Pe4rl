import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { NotificationToast } from "@/components/NotificationToast";
import { PaperFooter } from "@/components/PaperFooter";
import { SiteDock } from "@/components/SiteDock";
import { SiteHeader } from "@/components/SiteHeader";
import { getAdminActor } from "@/lib/admin-auth";
import { pageTitle, SITE_NAME, SITE_TAGLINE, siteUrl } from "@/lib/site";
import "./globals.css";
import "./paper.css";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: { default: pageTitle("Home"), template: "%s" },
  description: SITE_TAGLINE,
  openGraph: {
    title: SITE_NAME,
    description: SITE_TAGLINE,
    url: siteUrl(),
    siteName: SITE_NAME,
    type: "website",
  },
  robots: { index: true, follow: true },
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // A fresh proxy nonce is attached to every request, so pages cannot be
  // statically pre-rendered without one. Data stays cached in `unstable_cache`
  // (home/trending/leaderboard/repo tags); only the HTML shell is dynamic.
  await connection();
  // This is only a navigation shortcut; the /admin pages and APIs keep their
  // own fresh authorization checks. Fail closed so a lookup error never breaks
  // public pages or exposes the shortcut.
  const adminActor = await getAdminActor().catch(() => null);
  const showAdminPanel = adminActor?.kind === "admin";
  return (
    <html lang="en">
      <body className="paper-body">
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <SiteHeader showAdminPanel={showAdminPanel} />
        <main id="main" className="site-main">
          {children}
        </main>
        <PaperFooter showAdminPanel={showAdminPanel} />
        <SiteDock showAdminPanel={showAdminPanel} />
        <NotificationToast />
      </body>
    </html>
  );
}
