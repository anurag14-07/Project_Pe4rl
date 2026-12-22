import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

import { AdminUserSessionActions } from "./AdminUserSessionActions";

describe("AdminUserSessionActions", () => {
  it("renders a confirmed session-revocation action without inline styles", () => {
    const html = renderToStaticMarkup(
      createElement(AdminUserSessionActions, {
        userId: "33333333-3333-4333-8333-333333333333",
        login: "octocat",
        activeSessionCount: 2,
      }),
    );

    expect(html).toContain("Sign out sessions");
    expect(html).toContain("Deletes every database session row for @octocat — 2 active now");
    expect(html).toContain("The action is audit-logged and cannot be undone");
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Sign out sessions");
    expect(html).not.toContain("Confirm sign out");
    expect(html).not.toContain("sessionToken");
    expect(html).not.toContain("style=");
    expect(html).not.toContain("onclick=");
  });
});
