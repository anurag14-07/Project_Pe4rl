import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NotificationToastsView } from "./NotificationToast";

const FIRST = {
  id: "22222222-2222-4222-8222-222222222222",
  kind: "points_awarded" as const,
  title: "Points awarded",
  body: "+120 points for a merged PR.",
  href: "/points",
  createdAt: "2026-12-19T12:00:00.000Z",
};

const SECOND = {
  id: "33333333-3333-4333-8333-333333333333",
  kind: "decoration_unlocked" as const,
  title: "Decoration unlocked",
  body: "First Merge",
  href: null,
  createdAt: "2026-12-19T11:00:00.000Z",
};

function clean(html: string): string {
  return html.replace(/<!-- -->/g, "");
}

describe("NotificationToastsView", () => {
  it("renders nothing when there are no unread notifications", () => {
    const html = renderToString(
      createElement(NotificationToastsView, {
        notifications: [],
        pending: false,
        onRead: vi.fn(),
        onReadAll: vi.fn(),
      }),
    );
    expect(html).toBe("");
  });

  it("renders each toast, safe links and read actions", () => {
    const html = clean(
      renderToString(
        createElement(NotificationToastsView, {
          notifications: [FIRST, SECOND],
          pending: false,
          onRead: vi.fn(),
          onReadAll: vi.fn(),
        }),
      ),
    );
    expect(html).toContain('aria-label="Notifications"');
    expect(html).toContain("Points awarded");
    expect(html).toContain("+120 points for a merged PR.");
    expect(html).toContain('data-kind="points_awarded"');
    expect(html).toContain('data-kind="decoration_unlocked"');
    expect(html).toContain('href="/points"');
    expect(html).toContain("Decoration unlocked");
    expect(html).toContain("Mark all as read");
    expect(html).toContain('aria-label="Mark &quot;Points awarded&quot; as read"');
  });

  it("disables actions while a mutation is pending", () => {
    const html = renderToString(
      createElement(NotificationToastsView, {
        notifications: [FIRST],
        pending: true,
        onRead: vi.fn(),
        onReadAll: vi.fn(),
      }),
    );
    expect(html).toContain('disabled=""');
  });
});
