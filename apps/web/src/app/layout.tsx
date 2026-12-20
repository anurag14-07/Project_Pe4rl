import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { AnnouncementBar } from "@/components/AnnouncementBar";
import { NotificationToast } from "@/components/NotificationToast";
import { SiteDock } from "@/components/SiteDock";
import { SiteHeader } from "@/components/SiteHeader";
import { pageTitle, SITE_NAME, SITE_TAGLINE, siteUrl } from "@/lib/site";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: { default: pageTitle("Home"), template: `%s — ${SITE_NAME}` },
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
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <AnnouncementBar />
        <SiteHeader />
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
        <SiteDock />
        <NotificationToast />
      </body>
    </html>
  );
}
