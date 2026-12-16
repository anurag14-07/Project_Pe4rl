import type { Metadata } from "next";
import type { ReactNode } from "react";
import { pageTitle } from "@/lib/site";
import "./globals.css";

export const metadata: Metadata = {
  title: pageTitle("Home"),
  description: "Find open-source issues worth solving, claim them, and earn points.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
