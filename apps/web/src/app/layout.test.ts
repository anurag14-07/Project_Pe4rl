import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connection: vi.fn(async () => undefined),
  getAdminActor: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: mocks.connection }));
vi.mock("@/lib/admin-auth", () => ({ getAdminActor: mocks.getAdminActor }));
vi.mock("@/components/NotificationToast", () => ({ NotificationToast: () => null }));
vi.mock("@/lib/site", () => ({
  pageTitle: (page: string) => `${page} · MUGEN`,
  SITE_NAME: "MUGEN",
  SITE_TAGLINE: "Find a welcoming open-source repo.",
  siteUrl: () => "http://localhost:3000",
}));

import RootLayout from "./layout";

const page = createElement("p", null, "Page content");

beforeEach(() => {
  mocks.connection.mockClear();
  mocks.getAdminActor.mockReset();
});

describe("RootLayout admin shortcut", () => {
  it("renders the Admin Panel dock shortcut for a verified admin", async () => {
    mocks.getAdminActor.mockResolvedValue({
      kind: "admin",
      actor: { id: "user-1", githubId: "700001", login: "octocat" },
    });

    const html = renderToString(await RootLayout({ children: page }));

    expect(html).toContain("Admin Panel");
    expect(html).toContain('href="/admin"');
    expect(html).toContain("Page content");
    expect(mocks.getAdminActor).toHaveBeenCalledTimes(1);
  });

  it("hides the Admin Panel shortcut for unauthenticated or non-admin visitors", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "unauthenticated" });

    const html = renderToString(await RootLayout({ children: page }));

    expect(html).not.toContain("Admin Panel");
    expect(html).not.toContain('href="/admin"');
    expect(html).toContain("Page content");
  });

  it("fails closed without breaking public pages when the admin lookup rejects", async () => {
    mocks.getAdminActor.mockRejectedValue(new Error("database unavailable"));

    const html = renderToString(await RootLayout({ children: page }));

    expect(html).not.toContain("Admin Panel");
    expect(html).not.toContain('href="/admin"');
    expect(html).toContain("Page content");
  });
});
