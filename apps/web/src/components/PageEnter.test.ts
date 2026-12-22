import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pathname: "/projects",
}));

vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname }));

import { PageEnter } from "./PageEnter";

beforeEach(() => {
  mocks.pathname = "/projects";
});

describe("PageEnter", () => {
  it("scopes the CSS animation marker to the current pathname", () => {
    const html = renderToStaticMarkup(
      createElement(PageEnter, null, createElement("p", null, "Catalog")),
    );
    expect(html).toContain('class="page-enter"');
    expect(html).toContain('data-page-enter="/projects"');
    expect(html).toContain("Catalog");
    expect(html).not.toContain('style="');
  });

  it("keeps the same marker across query-only filter and tab changes", () => {
    const first = renderToStaticMarkup(
      createElement(PageEnter, null, createElement("p", null, "Filtered")),
    );
    const second = renderToStaticMarkup(
      createElement(PageEnter, null, createElement("p", null, "Other filter")),
    );
    expect(first).toContain('data-page-enter="/projects"');
    expect(second).toContain('data-page-enter="/projects"');
  });

  it("changes the marker when navigating to a different pathname", () => {
    mocks.pathname = "/admin/users";
    const html = renderToStaticMarkup(
      createElement(PageEnter, null, createElement("p", null, "Users")),
    );
    expect(html).toContain('data-page-enter="/admin/users"');
  });
});
