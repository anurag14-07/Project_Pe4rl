import type { Metadata } from "next";
import type { ReactNode } from "react";
import { NotificationToast } from "@/components/NotificationToast";
import { SiteHeader } from "@/components/SiteHeader";
import { pageTitle, SITE_NAME, SITE_TAGLINE, siteUrl } from "@/lib/site";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: { default: pageTitle("Home"), template: `%s · ${SITE_NAME}` },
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

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <SiteHeader />
        <main id="main" className="site-main">
          {children}
        </main>
        <footer className="site-footer">
          <div className="shell">
            <p>
              {SITE_NAME} lists hand-curated open-source repositories and their beginner-friendly
              issues. No account needed to browse.
            </p>
          </div>
        </footer>
        <NotificationToast />
      </body>
    </html>
  );
}
