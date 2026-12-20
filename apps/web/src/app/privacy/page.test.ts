import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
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
    expect(html).not.toContain("Placeholder");
  });
});
