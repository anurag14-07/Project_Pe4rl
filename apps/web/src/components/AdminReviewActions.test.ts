import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

import { AdminReviewActions } from "./AdminReviewActions";

describe("AdminReviewActions", () => {
  it("renders accessible approve, dismiss, defer and override forms for pending items", () => {
    const html = renderToStaticMarkup(
      createElement(AdminReviewActions, {
        repoId: "11111111-1111-4111-8111-111111111111",
        repoName: "octocat/hello-world",
        reviewState: "pending",
        status: "hidden",
      }),
    );

    expect(html).toContain('aria-label="Review actions for octocat/hello-world"');
    expect(html).toContain('aria-label="Approve octocat/hello-world"');
    expect(html).toContain('aria-label="Dismiss octocat/hello-world"');
    expect(html).toContain('aria-label="Defer octocat/hello-world"');
    expect(html).toContain('aria-label="Override octocat/hello-world"');
    expect(html).toContain('type="datetime-local"');
    expect(html).toContain('name="deferUntil"');
    expect(html).toContain('name="decision"');
    expect(html).toContain('value="approved"');
    expect(html).toContain("Approve and list");
    expect(html).toContain('value="dismissed"');
    expect(html).toContain("Dismiss");
    expect(html).toContain('maxLength="1000"');
    expect(html).toContain('required=""');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain("admin-override-prominent");
  });

  it("keeps override open and prominent for dismissed items and hides normal transitions", () => {
    const html = renderToStaticMarkup(
      createElement(AdminReviewActions, {
        repoId: "11111111-1111-4111-8111-111111111111",
        repoName: "octocat/hello-world",
        reviewState: "dismissed",
        status: "hidden",
      }),
    );

    expect(html).toContain("admin-override admin-override-prominent");
    expect(html).toContain("Override dismissal");
    expect(html).toContain("Dismissed repositories stay hidden");
    expect(html).not.toContain('aria-label="Approve octocat/hello-world"');
    expect(html).not.toContain('aria-label="Dismiss octocat/hello-world"');
    expect(html).not.toContain('aria-label="Defer octocat/hello-world"');
    expect(html).toContain('aria-label="Override octocat/hello-world"');
  });

  it("hides the approve form for an already approved and listed repository", () => {
    const html = renderToStaticMarkup(
      createElement(AdminReviewActions, {
        repoId: "11111111-1111-4111-8111-111111111111",
        repoName: "octocat/hello-world",
        reviewState: "approved",
        status: "listed",
      }),
    );

    expect(html).not.toContain('aria-label="Approve octocat/hello-world"');
    expect(html).not.toContain('aria-label="Defer octocat/hello-world"');
    expect(html).toContain('aria-label="Dismiss octocat/hello-world"');
    expect(html).toContain('aria-label="Override octocat/hello-world"');
  });
});
