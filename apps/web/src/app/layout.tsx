import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { NotificationToast } from "@/components/NotificationToast";
import { SiteDock } from "@/components/SiteDock";
import { getAdminActor } from "@/lib/admin-auth";
import { pageTitle, SITE_NAME, SITE_TAGLINE, siteUrl } from "@/lib/site";
import "./globals.css";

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
      <body>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <main id="main" className="site-main">
          {children}
        </main>
        <footer className="site-footer">
          <div className="shell footer-inner">
            <div>
              <p className="footer-brand mono">{SITE_NAME} / v2.0</p>
              <p className="footer-copy">
                Hand-curated open-source repositories and their beginner-friendly issues. No account
                needed to browse.
              </p>
            </div>
            <nav className="footer-links" aria-label="Footer">
              <a href="/leaderboard">Leaderboard</a>
              <a href="/how-points-work">How points work</a>
              <a href="/submit">Submit a repo</a>
              <a href="/about">About</a>
              <a href="/privacy">Privacy</a>
              <a href="/terms">Terms</a>
            </nav>
          </div>
        </footer>
        <SiteDock showAdminPanel={showAdminPanel} />
        <NotificationToast />
      </body>
    </html>
  );
}
