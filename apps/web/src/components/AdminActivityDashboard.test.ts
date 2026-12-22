import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AdminActivityDashboard } from "./AdminActivityDashboard";

const SUMMARY = {
  range: "daily" as const,
  activeNow: 4,
  uniqueVisitors: 1234,
  returningVisitors: 321,
  pageViews: 5678,
  series: [
    { startsAt: "2026-12-21T10:00:00Z", pageViews: 120, uniqueVisitors: 40 },
    { startsAt: "2026-12-21T11:00:00Z", pageViews: 200, uniqueVisitors: 60 },
  ],
  generatedAt: "2026-12-21T12:00:00.000Z",
};

describe("AdminActivityDashboard", () => {
  it("renders dark metric cards, sparklines and range tabs without inline styles", () => {
    const html = renderToStaticMarkup(createElement(AdminActivityDashboard, { initial: SUMMARY }));
    expect(html).toContain('class="activity-dashboard"');
    expect(html).toContain("Active now");
    expect(html).toContain("Unique visitors");
    expect(html).toContain("Returning");
    expect(html).toContain("Page views");
    expect(html).toContain("1,234");
    expect(html).toContain("5,678");
    expect(html).toContain("321");
    expect(html).toContain("activity-sparkline");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Daily");
    expect(html).toContain("All-time");
    expect(html).toContain("Refreshes every 10 seconds");
    expect(html).not.toContain('style="');
  });
});
