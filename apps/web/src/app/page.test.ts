import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/lib/data", () => ({
  getTrendingRepos: vi.fn(async () => []),
}));
vi.mock("@/lib/viewer", () => ({
  getViewer: vi.fn(async () => null),
  getViewerSafe: vi.fn(async () => null),
}));

import HomePage from "./page";

describe("HomePage", () => {
  it("renders the metallic Explore Projects CTA and no secondary share-repo button", async () => {
    const html = renderToStaticMarkup(await HomePage()).replace(/<!-- -->/g, "");
    expect(html).toContain('href="/projects"');
    expect(html).toContain('class="explore-metallic-btn"');
    expect(html).toContain("Explore Projects");
    expect(html).not.toContain("Open-source companion");
    expect(html).not.toContain("Share your repo");
    expect(html).not.toContain('href="/my-repo"');
    expect(html).not.toContain("<button");
    expect(html).not.toContain('style="');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<style");
  });
});
