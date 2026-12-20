import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GitCat } from "./GitCat";
import { HomeSwitcher } from "./HomeSwitcher";
import { SiteDock } from "./SiteDock";

describe("MUGEN shell chrome", () => {
  it("renders the five-item quick navigation dock for non-admins", () => {
    const html = renderToString(createElement(SiteDock));
    expect(html).toContain('aria-label="Quick navigation"');
    expect(html).toContain('href="/repos"');
    expect(html).toContain('href="/issues"');
    expect(html).toContain('href="/leaderboard"');
    expect(html).toContain('href="/points"');
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain("Admin Panel");
    expect(html).not.toContain("site-dock-list--admin");
    expect(html.match(/class="dock-link"/g)).toHaveLength(5);
  });

  it("adds the Admin Panel shortcut only when explicitly enabled", () => {
    const html = renderToString(createElement(SiteDock, { showAdminPanel: true }));
    expect(html).toContain("site-dock-list site-dock-list--admin");
    expect(html).toContain('class="site-dock-admin"');
    expect(html).toContain('href="/admin"');
    expect(html).toContain("Admin Panel");
    expect(html.match(/class="dock-link"/g)).toHaveLength(6);
  });

  it("renders Git Cat with an accessible title and description", () => {
    const html = renderToString(createElement(GitCat));
    expect(html).toContain("Git Cat");
    expect(html).toContain("watching the cursor");
    expect(html).toContain('class="git-cat"');
  });

  it("server-renders both switcher panels with REPOS selected by default", () => {
    const html = renderToString(
      createElement(HomeSwitcher, {
        repos: createElement("p", null, "Repos panel content"),
        overview: createElement("p", null, "Overview panel content"),
      }),
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain("REPOS");
    expect(html).toContain("OVERVIEW");
    expect(html).toContain("Repos panel content");
    expect(html).toContain("Overview panel content");
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html.match(/ hidden=""/g)).toHaveLength(1);
  });
});
