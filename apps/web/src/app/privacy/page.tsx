import type { Metadata } from "next";
import { canonicalUrl, pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Privacy"),
  description: "OSQuest privacy placeholder: no trackers, browsing needs no account.",
  alternates: { canonical: canonicalUrl("/privacy") },
};

export default function PrivacyPage() {
  return (
    <div className="shell prose">
      <h1>Privacy</h1>
      <p className="lede">Placeholder — to be completed before public launch.</p>
      <p>
        OSQuest sets no third-party trackers and adds no analytics scripts. Browsing repositories
        and issues requires no account and stores nothing about you. When GitHub login arrives in a
        later part, this page will describe exactly what is stored and why.
      </p>
    </div>
  );
}
