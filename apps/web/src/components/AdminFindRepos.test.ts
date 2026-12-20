import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import type { AdminDiscoveryRequestSummary } from "@/lib/admin-discovery";
import {
  AdminFindRepos,
  adminDiscoveryErrorMessage,
  adminDiscoveryStatsMessage,
  adminDiscoveryStatusMessage,
  isAdminDiscoveryActive,
  parseAdminDiscoveryRequestSummary,
  parseAdminDiscoveryStatusPayload,
} from "./AdminFindRepos";

function summary(
  overrides: Partial<AdminDiscoveryRequestSummary> = {},
): AdminDiscoveryRequestSummary {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    status: "queued",
    requestedAt: "2026-12-21T12:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    resultLimit: 50,
    stats: {},
    errorMessage: null,
    ...overrides,
  };
}

describe("isAdminDiscoveryActive", () => {
  it("is true only while queued or running", () => {
    expect(isAdminDiscoveryActive(null)).toBe(false);
    expect(isAdminDiscoveryActive(summary({ status: "queued" }))).toBe(true);
    expect(isAdminDiscoveryActive(summary({ status: "running" }))).toBe(true);
    expect(isAdminDiscoveryActive(summary({ status: "completed" }))).toBe(false);
    expect(isAdminDiscoveryActive(summary({ status: "failed" }))).toBe(false);
  });
});

describe("parseAdminDiscoveryRequestSummary", () => {
  it("accepts valid summaries and preserves stats", () => {
    expect(parseAdminDiscoveryRequestSummary(summary({ stats: { stored: 2 } }))).toEqual(
      summary({ stats: { stored: 2 } }),
    );
    expect(parseAdminDiscoveryRequestSummary(summary({ status: "running" }))?.status).toBe(
      "running",
    );
    expect(parseAdminDiscoveryRequestSummary(summary({ status: "completed" }))?.status).toBe(
      "completed",
    );
    expect(parseAdminDiscoveryRequestSummary(summary({ status: "failed" }))?.status).toBe("failed");
  });

  it("rejects malformed summaries and unknown statuses", () => {
    expect(parseAdminDiscoveryRequestSummary(null)).toBeNull();
    expect(parseAdminDiscoveryRequestSummary([])).toBeNull();
    expect(parseAdminDiscoveryRequestSummary("queued")).toBeNull();
    expect(parseAdminDiscoveryRequestSummary(summary({ status: "deleted" as never }))).toBeNull();
    expect(parseAdminDiscoveryRequestSummary(summary({ id: "" }))).toBeNull();
    expect(parseAdminDiscoveryRequestSummary(summary({ requestedAt: "" }))).toBeNull();
    expect(parseAdminDiscoveryRequestSummary(summary({ startedAt: 12 as never }))).toBeNull();
    expect(parseAdminDiscoveryRequestSummary(summary({ finishedAt: {} as never }))).toBeNull();
    expect(parseAdminDiscoveryRequestSummary(summary({ errorMessage: 5 as never }))).toBeNull();
    expect(parseAdminDiscoveryRequestSummary(summary({ resultLimit: 0 }))).toBeNull();
    expect(parseAdminDiscoveryRequestSummary(summary({ resultLimit: 51 }))).toBeNull();
    expect(parseAdminDiscoveryRequestSummary(summary({ resultLimit: 1.5 }))).toBeNull();
    expect(parseAdminDiscoveryRequestSummary(summary({ stats: [] as never }))).toBeNull();
  });
});

describe("parseAdminDiscoveryStatusPayload", () => {
  it("returns the summary, null for no request, or invalid", () => {
    const request = summary({ status: "completed", stats: { stored: 1 } });
    expect(parseAdminDiscoveryStatusPayload({ ok: true, latest: { request } })).toEqual(request);
    expect(parseAdminDiscoveryStatusPayload({ ok: true, latest: null })).toBeNull();
    expect(parseAdminDiscoveryStatusPayload({ ok: false })).toBe("invalid");
    expect(parseAdminDiscoveryStatusPayload(null)).toBe("invalid");
    expect(parseAdminDiscoveryStatusPayload({ ok: true })).toBe("invalid");
    expect(parseAdminDiscoveryStatusPayload({ ok: true, latest: {} })).toBe("invalid");
    expect(parseAdminDiscoveryStatusPayload({ ok: true, latest: { request: { id: "x" } } })).toBe(
      "invalid",
    );
  });
});

describe("adminDiscoveryErrorMessage", () => {
  it("maps error codes to actionable messages", () => {
    expect(adminDiscoveryErrorMessage("unauthenticated", 401)).toContain("session has expired");
    expect(adminDiscoveryErrorMessage("forbidden", 403)).toContain("Only administrators");
    expect(adminDiscoveryErrorMessage("rate_limited", 429, [], 42.2)).toBe(
      "Too many requests. Try again in 43 seconds.",
    );
    expect(adminDiscoveryErrorMessage("rate_limited", 429)).toContain("Try again in a minute");
    expect(adminDiscoveryErrorMessage("invalid_body", 400, ["(root)"])).toContain("(root)");
    expect(adminDiscoveryErrorMessage("invalid_json", 400)).toContain("could not be read");
    expect(adminDiscoveryErrorMessage("payload_too_large", 413)).toContain("could not be read");
    expect(adminDiscoveryErrorMessage("invalid_origin", 403)).toContain("blocked for security");
    expect(adminDiscoveryErrorMessage("cross_site_request", 403)).toContain("blocked for security");
    expect(adminDiscoveryErrorMessage("invalid_content_type", 415)).toContain(
      "blocked for security",
    );
    expect(adminDiscoveryErrorMessage("method_not_allowed", 405)).toContain("blocked for security");
    expect(adminDiscoveryErrorMessage("internal_error", 500)).toContain("Something went wrong");
    expect(adminDiscoveryErrorMessage("invalid_request", 400)).toContain("Something went wrong");
    expect(adminDiscoveryErrorMessage("unexpected", 418)).toBe("The request failed (HTTP 418).");
  });
});

describe("adminDiscoveryStatusMessage", () => {
  it("describes every request state without exposing raw internals", () => {
    expect(adminDiscoveryStatusMessage(null)).toBe("No repository search has run yet.");
    expect(adminDiscoveryStatusMessage(summary({ status: "queued" }))).toContain("Search queued");
    expect(adminDiscoveryStatusMessage(summary({ status: "running" }))).toContain(
      "Searching GitHub",
    );
    expect(
      adminDiscoveryStatusMessage(summary({ status: "completed", stats: { stored: 3 } })),
    ).toBe("Search complete — 3 repositories saved for review (limit 50).");
    expect(
      adminDiscoveryStatusMessage(summary({ status: "completed", stats: { stored: 1 } })),
    ).toBe("Search complete — 1 repository saved for review (limit 50).");
    expect(adminDiscoveryStatusMessage(summary({ status: "completed" }))).toBe(
      "Search complete — up to 50 repositories were saved for review.",
    );
    expect(
      adminDiscoveryStatusMessage(
        summary({ status: "failed", errorMessage: "GitHub unavailable" }),
      ),
    ).toBe("Search failed: GitHub unavailable");
    expect(adminDiscoveryStatusMessage(summary({ status: "failed", errorMessage: "  " }))).toBe(
      "Search failed. Try again.",
    );
    expect(adminDiscoveryStatusMessage(summary({ status: "failed" }))).toBe(
      "Search failed. Try again.",
    );
  });
});

describe("adminDiscoveryStatsMessage", () => {
  it("summarizes completed discovery counts only", () => {
    expect(adminDiscoveryStatsMessage(null)).toBeNull();
    expect(adminDiscoveryStatsMessage(summary({ status: "running" }))).toBeNull();
    expect(
      adminDiscoveryStatsMessage(
        summary({
          status: "completed",
          stats: { candidatesFound: 12, rejected: 7, skippedExisting: 3, stored: 2 },
        }),
      ),
    ).toBe("12 candidates checked · 7 failed quality gates · 3 already known");
    expect(
      adminDiscoveryStatsMessage(summary({ status: "completed", stats: { stored: 0 } })),
    ).toBeNull();
  });
});

describe("AdminFindRepos markup", () => {
  it("renders an enabled trigger and empty-state status when no request exists", () => {
    const html = renderToStaticMarkup(createElement(AdminFindRepos, { initialRequest: null }));
    expect(html).toContain("Find repos");
    expect(html).toContain("No repository search has run yet.");
    expect(html).not.toContain("disabled");
    expect(html).not.toContain('aria-busy="true"');
  });

  it("disables the trigger and shows queued/running status while work is active", () => {
    const queued = renderToStaticMarkup(
      createElement(AdminFindRepos, { initialRequest: summary({ status: "queued" }) }),
    );
    expect(queued).toContain("Finding repos…");
    expect(queued).toContain('disabled=""');
    expect(queued).toContain('aria-busy="true"');
    expect(queued).toContain("Search queued");
    expect(queued).toContain('role="status"');
    expect(queued).toContain('aria-live="polite"');

    const running = renderToStaticMarkup(
      createElement(AdminFindRepos, {
        initialRequest: summary({ status: "running", startedAt: "2026-12-21T12:01:00.000Z" }),
      }),
    );
    expect(running).toContain("Finding repos…");
    expect(running).toContain("Searching GitHub");
    expect(running).toContain('disabled=""');
  });

  it("re-enables the trigger and shows completion counts after a completed search", () => {
    const html = renderToStaticMarkup(
      createElement(AdminFindRepos, {
        initialRequest: summary({
          status: "completed",
          startedAt: "2026-12-21T12:01:00.000Z",
          finishedAt: "2026-12-21T12:02:00.000Z",
          stats: { candidatesFound: 12, rejected: 7, skippedExisting: 3, stored: 2 },
        }),
      }),
    );
    expect(html).toContain("Find repos");
    expect(html).not.toContain("disabled");
    expect(html).toContain("Search complete — 2 repositories saved for review (limit 50).");
    expect(html).toContain("12 candidates checked · 7 failed quality gates · 3 already known");
  });

  it("shows the failure reason and keeps the trigger available to retry", () => {
    const html = renderToStaticMarkup(
      createElement(AdminFindRepos, {
        initialRequest: summary({ status: "failed", errorMessage: "GitHub API unavailable" }),
      }),
    );
    expect(html).toContain("Search failed: GitHub API unavailable");
    expect(html).not.toContain("disabled");
  });
});
