import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Avoids loading/validating the full web env just for canonical URLs in metadata.
vi.mock("@/lib/site", () => ({
  canonicalUrl: (path: string) => `https://mugen.example${path}`,
  pageTitle: (page: string) => `${page} · MUGEN`,
}));

import TermsPage from "./page";

describe("TermsPage", () => {
  it("explains claims, EXP, submissions, acceptable use and data controls", () => {
    const html = renderToString(TermsPage()).replace(/<!-- -->/g, "");
    expect(html).toContain("<h1>Terms of use</h1>");
    expect(html).toContain("five active claims");
    expect(html).toContain("Claims and EXP");
    expect(html).toContain("no monetary value");
    expect(html).toContain("Repository submissions");
    expect(html).toContain('href="/my-repo"');
    expect(html).toContain("in-app notifications");
    expect(html).not.toContain("email");
    expect(html).toContain("Acceptable use");
    expect(html).toContain("First-party analytics");
    expect(html).toContain("respect Do Not Track");
    expect(html).toContain('href="/settings/account"');
    expect(html).toContain('href="/privacy"');
  });
});
