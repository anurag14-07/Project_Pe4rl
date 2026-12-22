import type { Metadata } from "next";
import { connection } from "next/server";
import { type ReactNode, Suspense } from "react";
import { AnalyticsBeacon } from "@/components/AnalyticsBeacon";
import { PageEnter } from "@/components/PageEnter";
import { PaperBackground } from "@/components/PaperBackground";
import { PaperFooter } from "@/components/PaperFooter";
import { SiteHeader } from "@/components/SiteHeader";
import { ViewerFooterAdminLink, ViewerSiteHeader } from "@/components/ViewerChrome";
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
  // (home/trending/leaderboard/repo tags); only the HTML shell is dynamic and
  // personalized slots stream in behind Suspense.
  await connection();
  return (
    <html lang="en">
      <body className="paper-body">
        <PaperBackground />
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <Suspense fallback={<SiteHeader pending />}>
          <ViewerSiteHeader />
        </Suspense>
        <main id="main" className="site-main">
          <PageEnter>{children}</PageEnter>
        </main>
        <PaperFooter
          adminLink={
            <Suspense fallback={null}>
              <ViewerFooterAdminLink />
            </Suspense>
          }
        />
        <AnalyticsBeacon />
      </body>
    </html>
  );
}
