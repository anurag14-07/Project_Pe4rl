import { describe, expect, it } from "vitest";
import {
  createVisitorHash,
  parseAnalyticsCollectBody,
  parseAnalyticsRange,
  shouldTrackAnalyticsPath,
} from "./analytics";

describe("analytics helpers", () => {
  it("accepts only normalized same-site page paths", () => {
    expect(parseAnalyticsCollectBody({ path: "/projects" })).toEqual({
      ok: true,
      path: "/projects",
    });
    expect(parseAnalyticsCollectBody({ path: "/u/octo%20cat" })).toEqual({
      ok: true,
      path: "/u/octo%20cat",
    });
    for (const value of [
      { path: "https://evil.example/" },
      { path: "//evil.example/x" },
      { path: "/projects?x=1" },
      { path: "/projects#top" },
      { path: "/projects\u0000" },
      { path: "" },
      { path: "/projects", extra: true },
    ]) {
      expect(parseAnalyticsCollectBody(value)).toEqual({ ok: false });
    }
  });

  it("defaults unknown ranges to daily and skips admin/API paths", () => {
    expect(parseAnalyticsRange("weekly")).toBe("weekly");
    expect(parseAnalyticsRange("all")).toBe("all");
    expect(parseAnalyticsRange("yearly")).toBe("daily");
    expect(parseAnalyticsRange(null)).toBe("daily");
    expect(shouldTrackAnalyticsPath("/")).toBe(true);
    expect(shouldTrackAnalyticsPath("/repos/acme/demo")).toBe(true);
    expect(shouldTrackAnalyticsPath("/admin")).toBe(false);
    expect(shouldTrackAnalyticsPath("/admin/activity")).toBe(false);
    expect(shouldTrackAnalyticsPath("/api/analytics/collect")).toBe(false);
  });

  it("hashes IP and user agent without emitting raw values", () => {
    const first = createVisitorHash({
      ip: "203.0.113.5",
      userAgent: "Mozilla/5.0 test",
      secret: "secret-value",
    });
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(
      createVisitorHash({
        ip: "203.0.113.5",
        userAgent: "Mozilla/5.0 test",
        secret: "secret-value",
      }),
    ).toBe(first);
    expect(
      createVisitorHash({
        ip: "203.0.113.6",
        userAgent: "Mozilla/5.0 test",
        secret: "secret-value",
      }),
    ).not.toBe(first);
    expect(first).not.toContain("203.0.113.5");
    expect(first).not.toContain("Mozilla");
  });
});
