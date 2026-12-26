import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Avoids loading/validating the full web env just for canonical URLs in metadata.
vi.mock("@/lib/site", () => ({
  canonicalUrl: (path: string) => `https://mugen.example${path}`,
  pageTitle: (page: string) => `${page} · MUGEN`,
}));

import PrivacyPage from "./page";

describe("PrivacyPage", () => {
  it("describes stored data, cookies, export and deletion accurately", () => {
    const html = renderToString(PrivacyPage()).replace(/<!-- -->/g, "");
    expect(html).toContain("<h1>Privacy</h1>");
    expect(html).toContain("read:user");
    expect(html).toContain("OAuth access tokens are discarded");
    expect(html).toContain("append-only");
    expect(html).toContain("Deleted user");
    expect(html).toContain('href="/settings/account"');
    expect(html).toContain('href="/terms"');
    expect(html).toContain("SameSite=Lax");
    expect(html).toContain("per-request ID, HTTP method, and path");
    expect(html).toContain("never query");
    expect(html).toContain("omit request headers, cookies");
    expect(html).toContain("EXP ledger");
    expect(html).toContain("project name");
    expect(html).toContain("what support you want from MUGEN");
    expect(html).toContain("Notifications are delivered in-app only");
    expect(html).toContain("first-party, privacy-friendly page-view counts");
    expect(html).toContain("keyed HMAC digest");
    expect(html).toContain("raw IP address and user agent are never stored");
    expect(html).toContain("no analytics or advertising cookies");
    expect(html).toContain("cookie-free");
    expect(html).toContain("keyed HMAC digest");
    expect(html).not.toContain("email provider");
    expect(html).not.toContain("queued emails");
    expect(html).not.toContain("Placeholder");
  });
});
