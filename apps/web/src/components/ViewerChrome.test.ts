import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getViewerSafe: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: vi.fn(),
  signOutOfOsQuest: vi.fn(),
}));
vi.mock("@/lib/viewer", () => ({ getViewerSafe: mocks.getViewerSafe }));

import type { Viewer } from "@/lib/viewer";
import { HomeExpChip } from "./HomeExpChip";
import { ViewerFooterAdminLink, ViewerSiteHeader } from "./ViewerChrome";

const VIEWER: Viewer = {
  id: "11111111-1111-4111-8111-111111111111",
  login: "octocat",
  avatarUrl: "https://avatars.githubusercontent.com/u/700001",
  expTotal: "1600",
  expTotalFormatted: "1,600",
  tierKey: "tier-novice",
  tierName: "Novice",
  isAdmin: false,
};

beforeEach(() => {
  mocks.getViewerSafe.mockReset();
});

describe("ViewerSiteHeader", () => {
  it("renders the admin link and inbox for a fresh verified admin viewer", async () => {
    mocks.getViewerSafe.mockResolvedValue({ ...VIEWER, isAdmin: true });
    const html = renderToStaticMarkup(await ViewerSiteHeader());

    expect(html).toContain('href="/admin"');
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain('href="/u/octocat"');
    expect(html).not.toContain('href="/claims"');
    expect(html).toContain('aria-label="Open notifications for octocat"');
    expect(html).not.toContain('aria-label="GitHub login"');
  });

  it("hides the admin link for a non-admin member", async () => {
    mocks.getViewerSafe.mockResolvedValue(VIEWER);
    const html = renderToStaticMarkup(await ViewerSiteHeader());

    expect(html).not.toContain('href="/admin"');
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain('href="/u/octocat"');
    expect(html).not.toContain('href="/claims"');
    expect(html).toContain('aria-label="Open notifications for octocat"');
  });

  it("falls back to the signed-out CTA and canonical Dashboard link when no viewer or lookup fails", async () => {
    mocks.getViewerSafe.mockResolvedValueOnce(null);
    const signedOut = renderToStaticMarkup(await ViewerSiteHeader());
    expect(signedOut).toContain('aria-label="GitHub login"');
    expect(signedOut).toContain('href="/dashboard"');
    expect(signedOut).not.toContain('href="/claims"');
    expect(signedOut).toContain('href="/login"');
    expect(signedOut).not.toContain("/login?callbackUrl=/dashboard");

    mocks.getViewerSafe.mockRejectedValueOnce(new Error("database unavailable"));
    const html = renderToStaticMarkup(await ViewerSiteHeader());
    expect(html).toContain('aria-label="GitHub login"');
    expect(html).not.toContain('href="/admin"');
    expect(html).toContain('href="/dashboard"');
    expect(html).not.toContain("/login?callbackUrl=/dashboard");
  });
});

describe("ViewerFooterAdminLink", () => {
  it("renders the Admin panel shortcut only for admins", async () => {
    mocks.getViewerSafe.mockResolvedValueOnce({ ...VIEWER, isAdmin: true });
    expect(renderToStaticMarkup(await ViewerFooterAdminLink())).toContain('href="/admin"');

    mocks.getViewerSafe.mockResolvedValueOnce(VIEWER);
    expect(renderToStaticMarkup(await ViewerFooterAdminLink())).toBe("");
  });

  it("fails closed on lookup errors", async () => {
    mocks.getViewerSafe.mockRejectedValueOnce(new Error("database unavailable"));
    expect(renderToStaticMarkup(await ViewerFooterAdminLink())).not.toContain('href="/admin"');
  });
});

describe("HomeExpChip", () => {
  it("streams the EXP chip only for a signed-in viewer", async () => {
    mocks.getViewerSafe.mockResolvedValueOnce(VIEWER);
    const html = renderToStaticMarkup(await HomeExpChip());
    expect(html).toContain('class="exp-chip"');
    expect(html).toContain("1,600");
    expect(html).toContain("EXP");

    mocks.getViewerSafe.mockResolvedValueOnce(null);
    expect(renderToStaticMarkup(await HomeExpChip())).toBe("");
  });

  it("renders nothing when the viewer lookup fails", async () => {
    mocks.getViewerSafe.mockRejectedValueOnce(new Error("database unavailable"));
    expect(renderToStaticMarkup(await HomeExpChip())).toBe("");
  });
});
