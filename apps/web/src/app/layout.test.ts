import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connection: vi.fn(async () => undefined),
  getViewerSafe: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: mocks.connection }));
vi.mock("next/navigation", () => ({ usePathname: () => "/projects" }));
vi.mock("@/lib/viewer", () => ({ getViewerSafe: mocks.getViewerSafe }));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: vi.fn(),
  signOutOfOsQuest: vi.fn(),
}));
vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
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
  mocks.getViewerSafe.mockReset();
  // Keep the streamed viewer lookup pending so the layout shell renders
  // immediately with its pending fallback, as it would on a slow database.
  mocks.getViewerSafe.mockReturnValue(new Promise(() => undefined));
});

describe("RootLayout", () => {
  it("awaits connection and renders the shell without waiting on the viewer lookup", async () => {
    const html = renderToString(await RootLayout({ children: page }));

    expect(mocks.connection).toHaveBeenCalledTimes(1);
    expect(mocks.getViewerSafe).toHaveBeenCalled();
    expect(html).toContain("Page content");
    expect(html).toContain("Skip to content");
    expect(html).toContain('href="/projects"');
    expect(html).toContain('href="/my-repo"');
    expect(html).toContain('href="/dashboard"');
    expect(html).not.toContain('href="/claims"');
    expect(html).toContain('href="/about"');
    expect(html).toContain('class="site-nav-account-skeleton"');
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain('aria-label="GitHub login"');
  });

  it("mounts the global background canvas behind the chrome on every page", async () => {
    const html = renderToString(await RootLayout({ children: page }));

    const canvasIndex = html.indexOf('id="paper-bg-canvas"');
    expect(canvasIndex).toBeGreaterThan(-1);
    expect(html).toContain('class="paper-bg-canvas"');
    expect(html).toContain('aria-hidden="true"');
    expect(canvasIndex).toBeLessThan(html.indexOf("skip-link"));
    expect(canvasIndex).toBeLessThan(html.indexOf("site-header"));
    expect(canvasIndex).toBeLessThan(html.indexOf("site-main"));
    expect(canvasIndex).toBeLessThan(html.indexOf("paper-footer"));
    expect(html).not.toContain('id="paper-bg-canvas" style=');
  });

  it("wraps page content in the pathname-scoped page-enter container", async () => {
    const html = renderToString(await RootLayout({ children: page }));

    expect(html).toContain('class="page-enter"');
    expect(html).toContain('data-page-enter="/projects"');
    expect(html.indexOf('class="page-enter"')).toBeLessThan(html.indexOf("Page content"));
  });

  it("does not render the admin footer shortcut while the viewer lookup is pending", async () => {
    const html = renderToString(await RootLayout({ children: page }));

    expect(html).not.toContain("Admin panel");
    expect(html).not.toContain('href="/admin"');
  });
});
